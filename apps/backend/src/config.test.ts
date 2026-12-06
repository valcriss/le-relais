import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const base = {
  RELAIS_PUBLIC_URL: 'https://relais.exemple.test',
  DATABASE_URL: 'postgresql://u@h/db',
  RELAIS_MASTER_KEY_FILE: '/run/secrets/master',
  RELAIS_SETUP_TOKEN_FILE: '/run/secrets/setup',
};

describe('loadConfig', () => {
  it('applique les valeurs par défaut', () => {
    expect(loadConfig(base)).toEqual({
      host: '0.0.0.0',
      port: 3000,
      logLevel: 'info',
      version: '0.0.0-dev',
      databaseUrl: base.DATABASE_URL,
      publicUrl: base.RELAIS_PUBLIC_URL,
      cookieSecure: true,
      masterKeyFile: base.RELAIS_MASTER_KEY_FILE,
      setupTokenFile: base.RELAIS_SETUP_TOKEN_FILE,
      webauthnRpId: 'relais.exemple.test',
      webauthnRpName: 'Le Relais',
      smtpUrl: undefined,
      mailFrom: 'Le Relais <securite@relais.invalid>',
      authRateLimit: 10,
      apiRateLimit: 300,
      schedulerIntervalSeconds: 300,
      storageDir: '/var/lib/relais/files',
      maxUploadBytes: 100 * 1024 * 1024,
      maxExportBytes: 256 * 1024 * 1024,
      agentPort: 8443,
      agentUrl: 'https://relais.exemple.test:8443',
      agentHosts: ['relais.exemple.test'],
      backupDir: '/var/lib/relais/backups',
      metricsToken: undefined,
    });
  });

  it('configure les sauvegardes et le jeton des métriques', () => {
    const token = 'jeton-de-metriques-assez-long-1234';
    expect(
      loadConfig({ ...base, RELAIS_BACKUP_DIR: '/data/sauvegardes', RELAIS_METRICS_TOKEN: token }),
    ).toMatchObject({ backupDir: '/data/sauvegardes', metricsToken: token });
    expect(() => loadConfig({ ...base, RELAIS_METRICS_TOKEN: 'court' })).toThrow(
      'RELAIS_METRICS_TOKEN invalide',
    );
  });

  it('configure l’écoute des agents', () => {
    expect(
      loadConfig({
        ...base,
        RELAIS_AGENT_PORT: '9443',
        RELAIS_AGENT_URL: 'https://agents.exemple.test:9443',
        RELAIS_AGENT_HOSTS: 'agents.exemple.test, 10.0.0.5,',
      }),
    ).toMatchObject({
      agentPort: 9443,
      agentUrl: 'https://agents.exemple.test:9443',
      agentHosts: ['agents.exemple.test', '10.0.0.5'],
    });
    expect(loadConfig({ ...base, RELAIS_AGENT_PORT: '0' }).agentPort).toBe(0);
    expect(loadConfig({ ...base, RELAIS_AGENT_URL: 'https://[::1]:8443' }).agentHosts).toEqual([
      '::1',
    ]);
  });

  it.each([
    ['RELAIS_AGENT_PORT', '70000'],
    ['RELAIS_AGENT_PORT', 'x'],
    ['RELAIS_AGENT_URL', 'pas une url'],
  ])('rejette %s invalide (%s)', (name, value) => {
    expect(() => loadConfig({ ...base, [name]: value })).toThrow(`${name} invalide`);
  });

  it("lit l'environnement", () => {
    const c = loadConfig({
      ...base,
      PORT: '8080',
      HOST: '127.0.0.1',
      RELAIS_LOG_LEVEL: 'debug',
      RELAIS_VERSION: '1.2.3',
      RELAIS_COOKIE_SECURE: 'false',
    });
    expect(c).toMatchObject({
      host: '127.0.0.1',
      port: 8080,
      logLevel: 'debug',
      version: '1.2.3',
      cookieSecure: false,
    });
  });

  it.each(['0', '70000', 'abc', '1.5'])('rejette un PORT invalide (%s)', (port) => {
    expect(() => loadConfig({ ...base, PORT: port })).toThrow('PORT invalide');
  });

  it('rejette un niveau de log inconnu', () => {
    expect(() => loadConfig({ ...base, RELAIS_LOG_LEVEL: 'verbeux' })).toThrow(
      'RELAIS_LOG_LEVEL invalide',
    );
  });

  it.each([
    'RELAIS_PUBLIC_URL',
    'DATABASE_URL',
    'RELAIS_MASTER_KEY_FILE',
    'RELAIS_SETUP_TOKEN_FILE',
  ])('exige %s', (name) => {
    expect(() => loadConfig({ ...base, [name]: '' })).toThrow(`${name} est requis`);
  });

  it("lit l'URL de base de données depuis un fichier secret", () => {
    const file = join(mkdtempSync(join(tmpdir(), 'relais-cfg-')), 'db');
    writeFileSync(file, 'postgresql://relais:mdp@db/relais\n');
    const rest: Record<string, string> = { ...base };
    delete rest['DATABASE_URL'];
    expect(loadConfig({ ...rest, DATABASE_URL_FILE: file }).databaseUrl).toBe(
      'postgresql://relais:mdp@db/relais',
    );
  });

  it('rejette une URL publique invalide', () => {
    expect(() => loadConfig({ ...base, RELAIS_PUBLIC_URL: 'pas une url' })).toThrow(
      'RELAIS_PUBLIC_URL invalide',
    );
  });

  it('une variable WebAuthn vide (Compose) retombe sur la valeur par défaut', () => {
    const c = loadConfig({ ...base, RELAIS_WEBAUTHN_RP_ID: '', RELAIS_WEBAUTHN_RP_NAME: '' });
    expect([c.webauthnRpId, c.webauthnRpName]).toEqual(['relais.exemple.test', 'Le Relais']);
  });

  it('configure WebAuthn et le transport e-mail explicitement', () => {
    const c = loadConfig({
      ...base,
      RELAIS_WEBAUTHN_RP_ID: 'exemple.test',
      RELAIS_WEBAUTHN_RP_NAME: 'Relais perso',
      RELAIS_SMTP_URL: 'smtp://127.0.0.1:51025',
      RELAIS_MAIL_FROM: 'a@exemple.test',
    });
    expect(c).toMatchObject({
      webauthnRpId: 'exemple.test',
      webauthnRpName: 'Relais perso',
      smtpUrl: 'smtp://127.0.0.1:51025',
      mailFrom: 'a@exemple.test',
    });
  });

  it("lit l'URL SMTP depuis un fichier secret", () => {
    const file = join(mkdtempSync(join(tmpdir(), 'relais-cfg-')), 'smtp');
    writeFileSync(file, 'smtp://127.0.0.1:51025\n');
    expect(loadConfig({ ...base, RELAIS_SMTP_URL_FILE: file }).smtpUrl).toBe(
      'smtp://127.0.0.1:51025',
    );
  });

  it.each(['0', 'abc', '1.5'])('rejette une limite de débit invalide (%s)', (v) => {
    expect(() => loadConfig({ ...base, RELAIS_AUTH_RATE_LIMIT: v })).toThrow(
      'RELAIS_AUTH_RATE_LIMIT invalide',
    );
  });

  it.each(['0', 'abc', '1.5', '20000'])('rejette une taille de dépôt invalide (%s)', (v) => {
    expect(() => loadConfig({ ...base, RELAIS_MAX_UPLOAD_MB: v })).toThrow(
      'RELAIS_MAX_UPLOAD_MB invalide',
    );
  });

  it.each(['0', 'abc', '1.5', '5000'])('rejette une taille d’export invalide (%s)', (v) => {
    expect(() => loadConfig({ ...base, RELAIS_MAX_EXPORT_MB: v })).toThrow(
      'RELAIS_MAX_EXPORT_MB invalide',
    );
    expect(loadConfig({ ...base, RELAIS_MAX_EXPORT_MB: '8' }).maxExportBytes).toBe(8 * 1024 * 1024);
  });

  it('configure le stockage des documents', () => {
    const c = loadConfig({ ...base, RELAIS_STORAGE_DIR: '/data/f', RELAIS_MAX_UPLOAD_MB: '5' });
    expect([c.storageDir, c.maxUploadBytes]).toEqual(['/data/f', 5 * 1024 * 1024]);
  });

  it('refuse une limite de débit API invalide et accepte une limite explicite', () => {
    expect(() => loadConfig({ ...base, RELAIS_API_RATE_LIMIT: '0' })).toThrow(
      'RELAIS_API_RATE_LIMIT',
    );
    expect(loadConfig({ ...base, RELAIS_API_RATE_LIMIT: '900' }).apiRateLimit).toBe(900);
  });

  it('configure la période du scheduler et refuse les valeurs hors bornes', () => {
    expect(
      loadConfig({ ...base, RELAIS_SCHEDULER_INTERVAL_SECONDS: '60' }).schedulerIntervalSeconds,
    ).toBe(60);
    for (const v of ['1', '4000', 'x'])
      expect(() => loadConfig({ ...base, RELAIS_SCHEDULER_INTERVAL_SECONDS: v })).toThrow(
        'RELAIS_SCHEDULER_INTERVAL_SECONDS',
      );
  });

  it('accepte une limite de débit explicite', () => {
    expect(loadConfig({ ...base, RELAIS_AUTH_RATE_LIMIT: '50' }).authRateLimit).toBe(50);
  });
});
