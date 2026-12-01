const fs = require('fs');
const sinon = require('sinon');
const chai = require('chai');

const TestConstants = require('../../test-constants.js');
const UsersConstants = require('../../../services/users/users.constants.js');
const UsersAgreementsService = require('../../../services/users/users.agreements.service.js');
const WebServerConstants = require('../../../web-server/web-server.constants.js');

describe('Users Agreements Service', function () {
  const _ctx = { reqID: 'testReq', lang: 'en', service: 'Users' };

  // the agreements, in their order
  const names = Object.keys(UsersConstants.Agreements);

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
  });

  after(async function () {});

  /**
   * the agreements in each language: their versions, dates and titles (the list), and each one with its document (its
   * blocks, as text); the operator details, the version and the date are filled in (no placeholder is left)
   */
  it('should get the agreements and their documents in each language', async () => {
    const legal = JSON.parse(TestConstants.LegalConfig);
    for (const lang of WebServerConstants.Languages) {
      // call
      const res = await UsersAgreementsService.getAll({ ..._ctx, lang });

      // check: the list, without the text
      chai.expect(res.status).to.equal(200);
      chai.expect(res.value.language).to.equal(lang);
      chai.expect(res.value.data.map((agreement) => agreement.name)).to.deep.equal(names);

      for (const agreement of res.value.data) {
        const expected = UsersConstants.Agreements[agreement.name];
        chai.expect(agreement).to.have.all.keys('name', 'version', 'date', 'title');
        chai.expect(agreement.version).to.equal(expected.version);
        chai.expect(agreement.date).to.equal(expected.date);
        chai.expect(agreement.title, `${lang} ${agreement.name}`).to.be.a('string').that.is.not.empty;

        // call: one agreement with its document
        const resOne = await UsersAgreementsService.getOne(agreement.name, { ..._ctx, lang });

        // check: the same agreement, with its blocks (the title first), as text
        chai.expect(resOne.status).to.equal(200);
        const document = resOne.value;
        chai.expect(document).to.include({ language: lang, ...agreement });
        chai.expect(document.blocks[0]).to.deep.equal({ type: 'h1', text: agreement.title });
        for (const block of document.blocks) {
          chai.expect(block.type).to.be.oneOf(['h1', 'h2', 'p', 'ul']);
          const texts = block.type === 'ul' ? block.items : [block.text];
          for (const text of texts) {
            chai.expect(text).to.be.a('string').that.is.not.empty;
            chai.expect(text).to.not.include('\n'); // the lines of a paragraph or of a list item are joined
          }
        }

        // check: the placeholders are filled in (the operator, its contact, the version and the date)
        const text = JSON.stringify(document.blocks);
        chai.expect(text, `${lang} ${agreement.name}`).to.not.match(/\{[A-Za-z]+\}/);
        chai.expect(text).to.include(legal.name);
        chai.expect(text).to.include(legal.email);
        chai.expect(text).to.include(`${expected.version}`);
        chai.expect(text).to.include(expected.date);
      }
    }

    // check: a list is a block with its items (the restrictions of the license)
    const eula = (await UsersAgreementsService.getOne('eula', _ctx)).value;
    chai.expect(eula.blocks.some((block) => block.type === 'ul' && block.items.length > 1)).to.equal(true);

    // case: a language without documents: the default one
    const resOther = await UsersAgreementsService.getAll({ ..._ctx, lang: 'de' });
    chai.expect(resOther.value.language).to.equal(WebServerConstants.Languages[0]);
    const resNone = await UsersAgreementsService.getOne('privacy', {});
    chai.expect(resNone.value.language).to.equal(WebServerConstants.Languages[0]);

    // case: not an agreement (also a name of an object property)
    for (const name of ['other', 'toString', '__proto__']) {
      chai.expect((await UsersAgreementsService.getOne(name, _ctx)).status, name).to.equal(404);
    }
  }).timeout(10000);

  /**
   * the documents are read at the start, from the folder of their version: the lines of a paragraph or of a list item
   * are joined, a placeholder without a value stays as it is, and a language without a document gets the one of the
   * default language
   */
  it('should read the documents at the start', async () => {
    const defaultLanguage = WebServerConstants.Languages[0];
    const text = [
      '# Title {operatorName}',
      '',
      'A paragraph',
      'on two lines {unknown}.',
      '## Section',
      '- an item',
      '  on two lines',
      '- another item',
      '',
      'Another paragraph.',
    ].join('\n');

    // stub: every document has this text, only the default language has documents
    const readFileSync = fs.readFileSync;
    const existsSync = fs.existsSync;
    const files = [];
    sinon.stub(fs, 'existsSync').callsFake((file) => existsSync(file) && file.includes(`${defaultLanguage}.`));
    sinon.stub(fs, 'readFileSync').callsFake((file, ...args) => {
      if (!`${file}`.includes('legal')) {
        return readFileSync(file, ...args);
      }
      files.push(file);
      return Buffer.from(text);
    });

    try {
      // call
      await UsersAgreementsService.init();
      const res = await UsersAgreementsService.getOne('eula', { ..._ctx, lang: 'ro' });

      // check: read from the folder of its version
      const eula = UsersConstants.Agreements.eula;
      chai
        .expect(files.some((file) => file.endsWith(`legal/v${eula.version}/${defaultLanguage}.eula.md`)))
        .to.equal(true);

      // check: the blocks, the lines joined, the unknown placeholder kept
      chai.expect(res.value.title).to.equal(`Title ${JSON.parse(TestConstants.LegalConfig).name}`);
      chai.expect(res.value.blocks.slice(1)).to.deep.equal([
        { type: 'p', text: 'A paragraph on two lines {unknown}.' },
        { type: 'h2', text: 'Section' },
        { type: 'ul', items: ['an item on two lines', 'another item'] },
        { type: 'p', text: 'Another paragraph.' },
      ]);

      // check: the language without documents has the ones of the default language
      const resDefault = await UsersAgreementsService.getOne('eula', { ..._ctx, lang: defaultLanguage });
      chai.expect(res.value.blocks).to.deep.equal(resDefault.value.blocks);
    } finally {
      // the real documents again
      sinon.restore();
      await UsersAgreementsService.init();
    }
  }).timeout(10000);
});
