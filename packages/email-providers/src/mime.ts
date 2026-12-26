import nodemailer from 'nodemailer';
import type { EmailMessage } from './types.js';

/** The message in the words of Nodemailer. */
export const toMail = (message: EmailMessage) => ({
  messageId: `<${message.messageId}>`,
  from: { address: message.from.email, name: message.from.name ?? '' },
  to: message.to,
  cc: message.cc,
  replyTo: message.replyTo,
  subject: message.subject,
  html: message.html,
  text: message.text,
  headers: message.headers,
  attachments: message.attachments?.map(({ filename, contentType, contentId, content }) => ({
    filename,
    contentType,
    content,
    ...(contentId && { cid: contentId }),
  })),
});

/** A complete MIME message. It does not name the BCC recipients. */
export async function toMime(message: EmailMessage): Promise<Uint8Array<ArrayBuffer>> {
  const transport = nodemailer.createTransport({
    streamTransport: true,
    buffer: true,
    newline: 'windows',
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  const { message: mime } = await transport.sendMail(toMail(message));
  return new Uint8Array(mime as Buffer);
}
