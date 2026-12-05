import { beforeEach, describe, expect, it } from 'vitest';
import { disabledMailer, smtpMailer } from './mailer.js';

// Mailpit est le seul destinataire autorisé en test : aucun serveur SMTP réel n'est joignable.
const SMTP = process.env['MAILPIT_SMTP_URL'] ?? 'smtp://127.0.0.1:51025';
const API = process.env['MAILPIT_API_URL'] ?? 'http://127.0.0.1:58025';

interface Summary {
  Subject: string;
  To: { Address: string }[];
}

beforeEach(async () => {
  await fetch(`${API}/api/v1/messages`, { method: 'DELETE' });
});

describe('transport e-mail', () => {
  it('délivre à Mailpit via SMTP', async () => {
    const mailer = smtpMailer(SMTP, 'Le Relais <test@relais.invalid>');
    expect(mailer.enabled).toBe(true);
    await mailer.send({ to: 'proprietaire@exemple.test', subject: 'Essai', text: 'Bonjour' });
    const list = (await (await fetch(`${API}/api/v1/messages`)).json()) as {
      messages: Summary[];
    };
    expect(list.messages).toHaveLength(1);
    expect(list.messages[0]?.Subject).toBe('Essai');
    expect(list.messages[0]?.To[0]?.Address).toBe('proprietaire@exemple.test');
  });

  it('échoue explicitement si le serveur est injoignable (aucun repli)', async () => {
    const mailer = smtpMailer('smtp://127.0.0.1:1', 'a@exemple.test');
    await expect(mailer.send({ to: 'b@exemple.test', subject: 's', text: 't' })).rejects.toThrow();
  });

  it('le transport désactivé refuse d’envoyer', async () => {
    expect(disabledMailer.enabled).toBe(false);
    await expect(disabledMailer.send({ to: 'a@b.test', subject: 's', text: 't' })).rejects.toThrow(
      'mailer_disabled',
    );
  });
});
