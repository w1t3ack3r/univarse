import nodemailer from 'nodemailer';

export const MAILER = Symbol('MAILER');

export interface OutboundEmail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  /** Stable id for receiver-side de-duplication of at-least-once delivery (spec 0002 B6). */
  readonly messageId?: string;
  /** Spec 0050 Q16: how the institution signs its email, set by the worker as it sends (B12). The address stays UniVarse's. */
  readonly fromName?: string;
  readonly replyTo?: string;
}

/** Port for transactional email (docs/15 §3). Adapters: SMTP (dev: Mailpit), provider API later. */
export interface Mailer {
  send(mail: OutboundEmail): Promise<void>;
}

export class SmtpMailer implements Mailer {
  private readonly transport;
  private readonly address: string;

  constructor(
    url: string,
    private readonly from: string,
  ) {
    this.address = /<([^>]+)>/.exec(from)?.[1] ?? from;
    // Bounded so a stuck SMTP server can't hold the worker's transaction open (spec 0002 Part B).
    this.transport = nodemailer.createTransport({ url, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 10_000 });
  }

  async send(mail: OutboundEmail): Promise<void> {
    await this.transport.sendMail({
      // As name and address, never one string: the library quotes the name, so it can't add a header or an address.
      from: mail.fromName ? { name: mail.fromName, address: this.address } : this.from,
      ...(mail.replyTo ? { replyTo: { name: '', address: mail.replyTo } } : {}),
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      ...(mail.messageId ? { messageId: mail.messageId } : {}),
    });
  }
}
