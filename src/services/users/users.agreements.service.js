/**
 * Users agreements service: the documents of the agreements that a user accepts to use its account
 * - the agreements (UsersConstants.Agreements): eula (the end user license agreement), terms (the terms and
 *   conditions), privacy (the privacy policy, GDPR), each one document with a version and an effective date
 * - the documents are src/translations/legal/v<version>/<lang>.<name>.md, read once at the start: the operator details
 *   (SMALL_API_LEGAL_CONFIG), the version and the date are filled in, and the text is split into blocks (headings,
 *   paragraphs, lists), so a client shows them as text (never as html)
 * - the acceptance is kept on the user by the users service (postAgreements); the session of a user that has not
 *   accepted the current versions is limited by users-auth (validate, the pseudo-role agreements-pending)
 */
const fs = require('fs');
const path = require('path');

const ConfigSettings = require('../config.settings.js');
const UsersConstants = require('./users.constants.js');
const WebServerConstants = require('../../web-server/web-server.constants.js');

const Private = {
  // the documents of the current versions, by language and name: { en: { eula: { title, blocks } } }
  Documents: {},

  // the folder of the documents (a folder for each version)
  Folder: path.join(__dirname, '../../translations/legal'),

  /**
   * the text with its placeholders filled in ({operatorName}); a placeholder without a value stays as it is
   */
  expand: (text, args) => {
    return text.replaceAll(/\{([A-Za-z]+)\}/g, (placeholder, key) =>
      Object.hasOwn(args, key) ? args[key] : placeholder
    );
  },

  /**
   * a document (markdown: '#' and '##' headings, '- ' list items, paragraphs separated by an empty line) as blocks:
   * { title, blocks: [ { type: 'h1' | 'h2' | 'p', text } | { type: 'ul', items: [ text ] } ] }; the lines of a
   * paragraph or of a list item are joined, the title is the first '#' heading
   */
  parse: (text) => {
    const blocks = [];
    let current = null; // the paragraph or the list being read

    const rawLines = text.split(/\r?\n/);
    for (const rawLine of rawLines) {
      const line = rawLine.trim();
      if (!line) {
        current = null;
        continue;
      }

      const heading = /^(#{1,2})\s+(.*)$/.exec(line);
      if (heading) {
        current = null;
        blocks.push({ type: heading[1].length === 1 ? 'h1' : 'h2', text: heading[2].trim() });
        continue;
      }

      const item = /^-\s+(.*)$/.exec(line);
      if (item) {
        if (current?.type !== 'ul') {
          current = { type: 'ul', items: [] };
          blocks.push(current);
        }

        current.items.push(item[1].trim());
        continue;
      }

      // the next line of a list item, or of a paragraph
      if (current?.type === 'ul') {
        current.items[current.items.length - 1] += ` ${line}`;
      } else if (current?.type === 'p') {
        current.text += ` ${line}`;
      } else {
        current = { type: 'p', text: line };
        blocks.push(current);
      }
    }

    const title = blocks.find((block) => block.type === 'h1')?.text || '';
    return { title, blocks };
  },

  /**
   * the language of the documents of a request: its language when there are documents in it, the default otherwise
   */
  getLanguage: (_ctx) => {
    return Private.Documents[_ctx?.lang] ? _ctx.lang : WebServerConstants.Languages[0];
  },
};

const Public = {
  /**
   * read the documents of the current versions in every language (at the start): the default language must have all
   * of them (the start fails otherwise), another language uses the default document for a missing one
   */
  init: async () => {
    const legal = ConfigSettings.getLegalSettings().value;
    const defaultLanguage = WebServerConstants.Languages[0];

    Private.Documents = {};
    for (const lang of WebServerConstants.Languages) {
      Private.Documents[lang] = {};
      for (const [name, agreement] of Object.entries(UsersConstants.Agreements)) {
        const file = path.join(Private.Folder, `v${agreement.version}`, `${lang}.${name}.md`);
        if (!fs.existsSync(file) && lang !== defaultLanguage) {
          Private.Documents[lang][name] = Private.Documents[defaultLanguage][name];
          continue;
        }

        const args = {
          operatorName: legal.name,
          operatorAddress: legal.address,
          operatorEmail: legal.email,
          operatorCountry: legal.country,
          appUrl: process.env.SMALL_UI_URL || '',
          version: agreement.version,
          date: agreement.date,
        };
        const template = fs.readFileSync(file).toString();
        const text = Private.expand(template, args);
        Private.Documents[lang][name] = Private.parse(text);
      }
    }

    console.log(`\n${UsersConstants.ServiceName}: the documents of the agreements are loaded`);

    return true;
  },

  /**
   * the agreements (public: they are read before the setup of the account, and before the login), in the language of
   * the request, without their text (getOne)
   * returns { status, value: { language, data: [ { name, version, date, title } ] } }
   */
  getAll: async (_ctx) => {
    const language = Private.getLanguage(_ctx);
    const data = Object.entries(UsersConstants.Agreements).map(([name, agreement]) => ({
      name,
      version: agreement.version,
      date: agreement.date,
      title: Private.Documents[language][name].title,
    }));
    return { status: 200, value: { language, data } };
  },

  /**
   * an agreement with its document (public), in the language of the request
   * returns { status, value: { language, name, version, date, title, blocks } } or { status: 404, error }
   */
  getOne: async (objID, _ctx) => {
    const agreement = Object.hasOwn(UsersConstants.Agreements, objID) ? UsersConstants.Agreements[objID] : null;
    if (!agreement) {
      const msg = 'Agreement not found';
      return { status: 404, error: { message: msg, error: new Error(msg) } };
    }

    const language = Private.getLanguage(_ctx);
    const document = Private.Documents[language][objID];
    return {
      status: 200,
      value: { language, name: objID, version: agreement.version, date: agreement.date, ...document },
    };
  },
};

module.exports = { ...Public };
