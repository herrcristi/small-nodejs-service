/**
 * Users service
 */
const mailer = require('nodemailer');
const CommonUtils = require('./common.utils');

const Private = {
  // will be initialized on init
  Transporter: null,

  FromSender: null,
  ToSender: null,
};

const Public = {
  /**
   * init
   * smtpConfig: { host, port, user, password }
   */
  init: async (smtpConfig) => {
    const config = JSON.parse(smtpConfig);

    Private.FromSender = config.from;
    Private.ToSender = config.to; // override to for dev purposes

    // always TLS: on the port 465 from the start (secure), on another port by STARTTLS, which is required (a server
    // that does not offer it is refused: the password and the emailed links never go in clear text); the certificate
    // of the server is checked (nodemailer does it by default). In debug mode STARTTLS is used when the server offers
    // it (a test server of a development machine may not)
    // { port: '465' } -> { port: 465, secure: true, requireTLS: true }; { port: '587' } -> { secure: false, ... }
    const port = Number(config.port);
    Private.Transporter = mailer.createTransport({
      host: config.host,
      port,
      secure: port === 465,
      requireTLS: !CommonUtils.isDebug(),
      auth: {
        type: 'Regular',
        user: config.user,
        pass: config.password,
      },
    });

    try {
      let r = await Private.Transporter.verify();
      if (!r) {
        throw new Error('Email setup verified failed');
      }

      console.log(`\nEmail inited successfully ${r}`);
    } catch (e) {
      console.log(`\nFailed to init email sender: ${JSON.stringify(e.message || e)}`);
      Private.Transporter = null;
      process.exit(1);
    }
  },

  /**
   * send email
   */
  sendEmail: async (to, subject, body, _ctx) => {
    try {
      const msg = {
        from: Private.FromSender,
        to,
        subject,
        html: body,
      };

      // override to for dev purposes
      if (CommonUtils.isDebug() && Private.ToSender) {
        msg.to = Private.ToSender;
      }

      let r = await Private.Transporter.sendMail(msg);

      console.log(`\nEmail sent to: ${to}. MessageID: ${r.messageId}`);
      return {
        status: 200,
        value: {
          messageID: r.messageId,
        },
      };
    } catch (e) {
      const msg = `Failed to send email to: ${to}`;
      console.log(`\n${msg}. ${e.stack}`);
      return {
        status: 500,
        error: { message: msg, error: new Error(msg) },
      };
    }
  },
};

module.exports = {
  ...Public,
};
