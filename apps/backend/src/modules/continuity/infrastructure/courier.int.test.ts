import { beforeEach, describe, expect, it } from 'vitest';
import { courierFrom, disabledCourier, smtpCourier } from './courier.js';

// Mailpit est le seul destinataire autorisé en test : aucun serveur SMTP réel n'est joignable.
const SMTP = process.env['MAILPIT_SMTP_URL'] ?? 'smtp://127.0.0.1:51025';
const API = process.env['MAILPIT_API_URL'] ?? 'http://127.0.0.1:58025';
const msg = { to: 'a@exemple.test', subject: 'Objet', text: 'Texte', html: '<p>Texte</p>' };

beforeEach(async () => {
  await fetch(`${API}/api/v1/messages`, { method: 'DELETE' });
});

describe('courier', () => {
  it('délivre à Mailpit avec un seul destinataire d’enveloppe', async () => {
    const c = smtpCourier(SMTP, 'Le Relais <relais@exemple.test>');
    expect(c.enabled).toBe(true);
    await c.deliver(msg);
    const list = (await (await fetch(`${API}/api/v1/messages`)).json()) as {
      messages: { Subject: string; To: { Address: string }[]; Cc: unknown[]; Bcc: unknown[] }[];
    };
    expect(list.messages).toHaveLength(1);
    expect(list.messages[0]?.To.map((t) => t.Address)).toEqual(['a@exemple.test']);
    expect(list.messages[0]?.Cc ?? []).toHaveLength(0);
  });

  it('échoue explicitement si le serveur est injoignable (aucun repli)', async () => {
    await expect(
      smtpCourier('smtp://127.0.0.1:1', 'a@exemple.test').deliver(msg),
    ).rejects.toThrow();
  });

  it('le courier désactivé refuse d’envoyer', async () => {
    expect(disabledCourier.enabled).toBe(false);
    await expect(disabledCourier.deliver(msg)).rejects.toThrow('mailer_disabled');
  });

  it('refus SMTP : adresse rejetée ou aucune acceptée = échec', async () => {
    const sent: Record<string, unknown>[] = [];
    const mk = (accepted: unknown[], rejected: unknown[]) =>
      courierFrom(
        {
          sendMail: (m) => {
            sent.push(m);
            return Promise.resolve({ accepted, rejected });
          },
        },
        'Le Relais <relais@exemple.test>',
      );
    await expect(mk(['a'], []).deliver(msg)).resolves.toBeUndefined();
    expect(sent[0]?.['envelope']).toEqual({ from: 'relais@exemple.test', to: ['a@exemple.test'] });
    await expect(mk([], ['a']).deliver(msg)).rejects.toThrow('smtp_rejected');
    await expect(mk([], []).deliver(msg)).rejects.toThrow('smtp_rejected');
    await expect(mk(['a'], ['b']).deliver(msg)).rejects.toThrow('smtp_rejected');
    // Expéditeur sans chevrons : utilisé tel quel pour l'enveloppe.
    await courierFrom(
      { sendMail: (m) => (sent.push(m), Promise.resolve({ accepted: ['a'], rejected: [] })) },
      'relais@exemple.test',
    ).deliver(msg);
    expect((sent.at(-1)?.['envelope'] as { from: string }).from).toBe('relais@exemple.test');
  });
});
