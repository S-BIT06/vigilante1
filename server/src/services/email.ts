import nodemailer from 'nodemailer';
import { config } from '../config.js';

export interface OutboundEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
  sentAt: string;
}

export const devEmailOutbox: OutboundEmail[] = [];

export async function sendEmail(msg: {
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<void> {
  if (config.smtpHost && config.smtpUser) {
    const transporter = nodemailer.createTransport({
      host: config.smtpHost,
      port: config.smtpPort,
      secure: config.smtpPort === 465,
      auth: {
        user: config.smtpUser,
        pass: config.smtpPass,
      },
    });
    await transporter.sendMail({
      from: config.smtpFrom,
      to: msg.to,
      subject: msg.subject,
      text: msg.text,
      html: msg.html,
    });
    return;
  }

  devEmailOutbox.push({
    ...msg,
    sentAt: new Date().toISOString(),
  });
  // Without a mail server the log is the only place to find a verification or reset link
  if (config.nodeEnv !== 'test') {
    console.info(`[MAIL NOT SENT, NO SMTP_HOST] To: ${msg.to} | Subject: ${msg.subject}\n${msg.text}`);
  }
}
