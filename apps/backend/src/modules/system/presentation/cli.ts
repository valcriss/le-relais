import { readFile } from 'node:fs/promises';
import { AppError } from '../../../shared/errors.js';
import { BackupError, type BackupService } from '../application/backup.service.js';
import type { SystemService } from '../application/system.service.js';

/**
 * Commandes d'exploitation de la console (« relais … »). Seules actions possibles : sauvegarde, vérification,
 * restauration, lecture manuelle d'une sauvegarde et maintenance. Aucune commande arbitraire, aucun accès distant,
 * aucun mot de passe de service : la clé de sauvegarde se lit dans un FICHIER (jamais en argument de ligne de commande).
 */
export interface CliContext {
  backups: BackupService;
  system: SystemService;
  out: (line: string) => void;
  err: (line: string) => void;
}

export const USAGE = `Usage :
  relais backup create [--key-file <clé>]
  relais backup list
  relais backup verify <fichier.rlb> [--key-file <clé>]
  relais backup restore <fichier.rlb> --key-file <clé> [--replace] [--dry-run] [--yes]
  relais backup decrypt <fichier.rlb> <sortie.tar.gz> --key-file <clé>
  relais maintenance on|off
La console doit être ARRÊTÉE pendant « backup restore ». La clé de sauvegarde n'est jamais dans la sauvegarde.`;

interface Parsed {
  positional: string[];
  flags: Map<string, string | true>;
}

const VALUE_FLAGS = new Set(['--key-file']);
const BOOL_FLAGS = new Set(['--replace', '--dry-run', '--yes']);

function parse(args: string[]): Parsed | string {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (!a.startsWith('--')) {
      positional.push(a);
    } else if (VALUE_FLAGS.has(a)) {
      const v = args[++i];
      if (v === undefined || v.startsWith('--')) return `Valeur manquante pour ${a}.`;
      flags.set(a, v);
    } else if (BOOL_FLAGS.has(a)) {
      flags.set(a, true);
    } else {
      return `Option inconnue : ${a}.`;
    }
  }
  return { positional, flags };
}

async function readKey(path: string): Promise<Buffer> {
  const key = Buffer.from((await readFile(path, 'utf8')).trim(), 'base64');
  if (key.length !== 32)
    throw new BackupError('bad_format', 'La clé doit contenir 32 octets (base64).');
  return key;
}

const CLI_ACTOR = (op: string) => ({ ownerId: 'cli', correlationId: `cli-${op}-${Date.now()}` });

/** Retourne le code de sortie ; n'affiche jamais de clé ni de contenu. */
export async function runCli(argv: string[], c: CliContext): Promise<number> {
  const [group, action, ...rest] = argv;
  const parsed = parse(rest);
  if (typeof parsed === 'string') {
    c.err(parsed);
    return 2;
  }
  const { positional, flags } = parsed;
  const keyFile = flags.get('--key-file');
  const keyPath = typeof keyFile === 'string' ? keyFile : undefined;
  try {
    if (group === 'backup' && action === 'create' && positional.length === 0) {
      const key = keyPath ? await readKey(keyPath) : await c.system.backupKey();
      const b = await c.backups.create('manual', key, CLI_ACTOR('create'));
      c.out(`Sauvegarde créée : ${b.name} (${b.bytes} octets, sha256 ${b.sha256})`);
      return 0;
    }
    if (group === 'backup' && action === 'list' && positional.length === 0) {
      const list = await c.backups.list();
      if (list.length === 0) c.out('Aucune sauvegarde.');
      for (const b of list) {
        c.out(
          `${b.name}  ${b.createdAt}  ${b.kind}  ${b.bytes} o${b.protected ? '  protégée' : ''}${
            b.verifyOk === null ? '' : b.verifyOk ? '  vérifiée' : '  ÉCHEC DE VÉRIFICATION'
          }`,
        );
      }
      return 0;
    }
    if (group === 'backup' && action === 'verify' && positional.length === 1) {
      const key = keyPath ? await readKey(keyPath) : await c.system.backupKey();
      const r = await c.backups.verify(positional[0]!, key, CLI_ACTOR('verify'));
      if (r.ok) {
        c.out(
          `Sauvegarde valide : ${r.tables} tables, ${r.rows} enregistrements, ${r.files} documents.`,
        );
        return 0;
      }
      c.err(`Sauvegarde invalide : ${r.problems.join(', ')}`);
      return 1;
    }
    if (group === 'backup' && action === 'restore' && positional.length === 1) {
      if (!keyPath) {
        c.err('--key-file est obligatoire pour restaurer (la clé n’est pas dans la sauvegarde).');
        return 2;
      }
      const dryRun = flags.has('--dry-run');
      if (!dryRun && !flags.has('--yes')) {
        c.err(
          'Restauration destructive : relancez avec --yes (console arrêtée) ou testez avec --dry-run.',
        );
        return 2;
      }
      const r = await c.backups.restore(
        positional[0]!,
        await readKey(keyPath),
        { replace: flags.has('--replace'), dryRun },
        CLI_ACTOR('restore'),
      );
      c.out(
        `${dryRun ? 'Simulation réussie' : 'Restauration terminée'} : ${r.tables} tables, ${r.rows} enregistrements, ${r.files} documents.`,
      );
      if (r.preRestoreBackup)
        c.out(`Sauvegarde de secours avant remplacement : ${r.preRestoreBackup}`);
      if (!dryRun) {
        c.out(
          'MODE SÉCURISÉ actif : démarrez la console, connectez-vous puis validez la reprise (Système).',
        );
      }
      return 0;
    }
    if (group === 'backup' && action === 'decrypt' && positional.length === 2 && keyPath) {
      await c.backups.decrypt(positional[0]!, await readKey(keyPath), positional[1]!);
      c.out(`Archive déchiffrée : ${positional[1]!} (tar.gz, à extraire avec « tar -xzf »).`);
      return 0;
    }
    if (
      group === 'maintenance' &&
      (action === 'on' || action === 'off') &&
      positional.length === 0
    ) {
      if (action === 'on') await c.system.startMaintenance(CLI_ACTOR('maintenance'));
      else await c.system.endMaintenance(CLI_ACTOR('maintenance'));
      c.out(action === 'on' ? 'Maintenance activée.' : 'Maintenance terminée.');
      return 0;
    }
  } catch (e) {
    if (e instanceof BackupError || e instanceof AppError) {
      c.err(`Échec : ${e.code} — ${e.message}`);
    } else if ((e as { code?: string }).code === 'ENOENT') {
      c.err('Échec : fichier introuvable.');
    } else {
      c.err('Échec : erreur inattendue.');
    }
    return 1;
  }
  c.err(USAGE);
  return 2;
}
