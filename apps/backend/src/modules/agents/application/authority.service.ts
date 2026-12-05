import 'reflect-metadata';
import { X509Certificate, createHash, webcrypto } from 'node:crypto';
import * as x509 from '@peculiar/x509';
import type { Db } from '../../../db.js';
import type { Clock } from '../../../shared/clock.js';
import type { Keyring } from '../../../shared/keyring.js';
import { validation } from '../../../shared/errors.js';

const ALG = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const;
const DAY = 86_400_000;
export const CLIENT_CERT_DAYS = 90;
const SERVER_CERT_DAYS = 365;
const CA_YEARS = 10;

export interface TlsMaterial {
  caCertPem: string;
  caSha256: string;
  serverCertPem: string;
  serverKeyPem: string;
}

export interface IssuedClient {
  certPem: string;
  fingerprint: string;
  notAfter: Date;
}

/** Empreinte SHA-256 (hex) du certificat DER : identité technique d'un agent. */
export const fingerprintDer = (der: Uint8Array): string =>
  createHash('sha256').update(der).digest('hex');

const pemOf = (der: ArrayBuffer | Uint8Array, label: string): string =>
  `-----BEGIN ${label}-----\n${Buffer.from(der as ArrayBuffer)
    .toString('base64')
    .replace(/(.{64})/g, '$1\n')
    .replace(/\n$/, '')}\n-----END ${label}-----\n`;

const san = (host: string): x509.JsonGeneralName => ({
  type: /^[0-9.]+$|:/.test(host) ? 'ip' : 'dns',
  value: host,
});

/**
 * Autorité de certification INTERNE (ECDSA P-256) : elle ne signe que des certificats clients d'agents (90 jours,
 * usage clientAuth) et le certificat serveur de l'écoute agent. Les clés sont scellées par le trousseau ; la clé
 * privée d'un agent ne quitte jamais l'agent (la console ne reçoit qu'une demande de signature).
 */
export class AuthorityService {
  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly keyring: Keyring,
  ) {}

  private async keyOf(sealed: string, context: string): Promise<CryptoKey> {
    const der = Buffer.from(this.keyring.open(sealed, context), 'base64');
    return webcrypto.subtle.importKey('pkcs8', der, ALG, true, ['sign']) as Promise<CryptoKey>;
  }
  private async seal(key: CryptoKey, context: string): Promise<string> {
    const der = await webcrypto.subtle.exportKey('pkcs8', key);
    return this.keyring.seal(Buffer.from(der).toString('base64'), context);
  }

  /** Crée l'autorité si besoin et renouvelle le certificat serveur (hôtes modifiés ou expiration proche). */
  async ensure(hosts: string[]): Promise<TlsMaterial> {
    const now = this.clock.now();
    const wanted = [...new Set(hosts)].sort().join(',');
    let row = await this.db.agentAuthority.findUnique({ where: { id: 'ca' } });
    if (!row) {
      const caKeys = await webcrypto.subtle.generateKey(ALG, true, ['sign', 'verify']);
      const ca = await x509.X509CertificateGenerator.createSelfSigned({
        serialNumber: this.serial(),
        name: 'CN=Le Relais - autorité des agents',
        notBefore: new Date(now.getTime() - 5 * 60_000),
        notAfter: new Date(now.getTime() + CA_YEARS * 365 * DAY),
        signingAlgorithm: ALG,
        keys: caKeys,
        extensions: [
          new x509.BasicConstraintsExtension(true, 0, true),
          new x509.KeyUsagesExtension(
            x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign,
            true,
          ),
        ],
      });
      row = await this.db.agentAuthority.create({
        data: {
          caCertPem: ca.toString('pem'),
          caKeySealed: await this.seal(caKeys.privateKey, 'agent-ca'),
          serverCertPem: '',
          serverKeySealed: '',
          serverHosts: '',
          serverExpires: now,
        },
      });
    }
    if (row.serverHosts !== wanted || row.serverExpires.getTime() - now.getTime() < 30 * DAY) {
      row = await this.issueServer(row.caCertPem, row.caKeySealed, hosts, wanted, now);
    }
    return {
      caCertPem: row.caCertPem,
      caSha256: fingerprintDer(new X509Certificate(row.caCertPem).raw),
      serverCertPem: row.serverCertPem,
      serverKeyPem: pemOf(
        Buffer.from(this.keyring.open(row.serverKeySealed, 'agent-server-key'), 'base64'),
        'PRIVATE KEY',
      ),
    };
  }

  private async issueServer(
    caCertPem: string,
    caKeySealed: string,
    hosts: string[],
    wanted: string,
    now: Date,
  ) {
    const keys = await webcrypto.subtle.generateKey(ALG, true, ['sign', 'verify']);
    const ca = new x509.X509Certificate(caCertPem);
    const notAfter = new Date(now.getTime() + SERVER_CERT_DAYS * DAY);
    const cert = await x509.X509CertificateGenerator.create({
      serialNumber: this.serial(),
      subject: 'CN=Le Relais - console',
      issuer: ca.subject,
      notBefore: new Date(now.getTime() - 5 * 60_000),
      notAfter,
      signingAlgorithm: ALG,
      publicKey: keys.publicKey,
      signingKey: await this.keyOf(caKeySealed, 'agent-ca'),
      extensions: [
        new x509.BasicConstraintsExtension(false, undefined, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
        new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth], true),
        new x509.SubjectAlternativeNameExtension(hosts.map(san)),
      ],
    });
    const keyDer = await webcrypto.subtle.exportKey('pkcs8', keys.privateKey);
    return this.db.agentAuthority.update({
      where: { id: 'ca' },
      data: {
        serverCertPem: cert.toString('pem'),
        serverKeySealed: this.keyring.seal(
          Buffer.from(keyDer).toString('base64'),
          'agent-server-key',
        ),
        serverHosts: wanted,
        serverExpires: notAfter,
      },
    });
  }

  private serial(): string {
    // 16 octets aléatoires, bit de poids fort à zéro (entier positif ASN.1).
    return `00${Buffer.from(webcrypto.getRandomValues(new Uint8Array(15))).toString('hex')}`.replace(
      /^00/,
      '01',
    );
  }

  /** Signe une demande de certificat d'agent : clé ECDSA P-256 exigée, sujet imposé par la console. */
  async signClient(csrPem: string, agentId: string): Promise<IssuedClient> {
    let csr: x509.Pkcs10CertificateRequest;
    try {
      csr = new x509.Pkcs10CertificateRequest(csrPem);
    } catch {
      throw validation('Demande de certificat illisible.');
    }
    const alg = csr.publicKey.algorithm as { name: string; namedCurve?: string };
    if (!(await csr.verify()) || alg.name !== 'ECDSA' || alg.namedCurve !== 'P-256') {
      throw validation('Demande de certificat refusée (signature ou clé ECDSA P-256 invalide).');
    }
    const row = await this.db.agentAuthority.findUniqueOrThrow({ where: { id: 'ca' } });
    const ca = new x509.X509Certificate(row.caCertPem);
    const now = this.clock.now();
    const notAfter = new Date(now.getTime() + CLIENT_CERT_DAYS * DAY);
    const cert = await x509.X509CertificateGenerator.create({
      serialNumber: this.serial(),
      subject: `CN=${agentId}`,
      issuer: ca.subject,
      notBefore: new Date(now.getTime() - 5 * 60_000),
      notAfter,
      signingAlgorithm: ALG,
      publicKey: csr.publicKey,
      signingKey: await this.keyOf(row.caKeySealed, 'agent-ca'),
      extensions: [
        new x509.BasicConstraintsExtension(false, undefined, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
        new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.clientAuth], true),
      ],
    });
    return {
      certPem: pemOf(cert.rawData, 'CERTIFICATE'),
      fingerprint: fingerprintDer(new Uint8Array(cert.rawData)),
      notAfter,
    };
  }
}
