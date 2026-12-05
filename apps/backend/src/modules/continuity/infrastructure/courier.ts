import { createTransport } from 'nodemailer';

export interface Outgoing {
  /** Destinataire d'enveloppe UNIQUE : jamais de Cc ni de Cci (docs/06, SIM-002). */
  to: string;
  subject: string;
  text: string;
  html: string;
}

/** Transport SMTP brut. Lève une erreur si le serveur refuse l'adresse : l'envoi n'est alors PAS accepté. */
export interface Courier {
  readonly enabled: boolean;
  /** `Reply-To` et expéditeur sont fixés par la configuration, jamais par l'appelant. */
  deliver(message: Outgoing): Promise<void>;
}

export const disabledCourier: Courier = {
  enabled: false,
  deliver: () => Promise.reject(new Error('mailer_disabled')),
};

interface Sender {
  sendMail(m: Record<string, unknown>): Promise<{ accepted: unknown[]; rejected: unknown[] }>;
}

/** Courier au-dessus d'un expéditeur nodemailer (injectable pour les tests des refus SMTP). */
export function courierFrom(sender: Sender, from: string): Courier {
  return {
    enabled: true,
    deliver: async (m) => {
      const info = await sender.sendMail({
        from,
        to: m.to,
        subject: m.subject,
        text: m.text,
        html: m.html,
        envelope: { from: from.match(/<([^>]+)>/)?.[1] ?? from, to: [m.to] },
      });
      if (info.rejected.length > 0 || info.accepted.length === 0) throw new Error('smtp_rejected');
    },
  };
}

/** Transport SMTP explicite (Mailpit en test) ; aucun repli vers un autre serveur. */
export function smtpCourier(url: string, from: string): Courier {
  const u = new URL(url);
  u.searchParams.set('connectionTimeout', '5000');
  u.searchParams.set('greetingTimeout', '5000');
  u.searchParams.set('socketTimeout', '10000');
  return courierFrom(createTransport(u.toString()) as unknown as Sender, from);
}
