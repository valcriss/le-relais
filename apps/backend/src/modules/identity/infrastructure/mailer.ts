import { createTransport } from 'nodemailer';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  /** Vrai si un transport est configuré ; sinon aucun e-mail ne part (jamais de repli vers un serveur réel). */
  readonly enabled: boolean;
  send(message: MailMessage): Promise<void>;
}

/** Aucun transport configuré : refuse d'envoyer plutôt que de deviner une destination. */
export const disabledMailer: Mailer = {
  enabled: false,
  send: () => Promise.reject(new Error('mailer_disabled')),
};

/** Transport SMTP explicite (Mailpit en test et développement). Délais courts : ne bloque jamais une connexion longtemps. */
export function smtpMailer(url: string, from: string): Mailer {
  const u = new URL(url);
  u.searchParams.set('connectionTimeout', '3000');
  u.searchParams.set('greetingTimeout', '3000');
  u.searchParams.set('socketTimeout', '5000');
  const transport = createTransport(u.toString());
  return {
    enabled: true,
    send: async (m) => {
      await transport.sendMail({ from, to: m.to, subject: m.subject, text: m.text });
    },
  };
}
