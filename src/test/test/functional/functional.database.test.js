const _ = require('lodash');
const assert = require('assert');
const sinon = require('sinon');
const chai = require('chai');

const DBMgr = require('../../../core/utils/database-manager.utils.js');
const DBOpsUtils = require('../../../core/utils/db-ops.utils.js');
const DBOpsArrayUtils = require('../../../core/utils/db-ops.array.utils.js');

const TestConstants = require('../../test-constants.js');

const AdminsService = require('../../../services/admins/admins.service.js');
const GroupsService = require('../../../services/groups/groups.service.js');
const ProfessorsService = require('../../../services/professors/professors.service.js');
const SchedulesService = require('../../../services/schedules/schedules.service.js');
const StudentsService = require('../../../services/students/students.service.js');
const UsersService = require('../../../services/users/users.service.js');
const UsersRest = require('../../../services/rest/users.rest.js');

const TestsUtils = require('../../tests.utils.js');

describe('Database Functional', function () {
  let _ctx = { reqID: 'Test-Database', lang: 'en' };
  let database = null;

  before(async function () {
    database = await DBMgr.connect(process.env.SMALL_API_DATABASE_URL, process.env.SMALL_API_DATABASE_DB, _ctx);
  });

  beforeEach(async function () {
    await database.collection('dbtests').deleteMany();
  });

  afterEach(async function () {
    sinon.restore();
    await database.collection('dbtests').deleteMany();
  });

  after(async function () {});

  /**
   * operations post & get
   */
  it('should operations post & get', async () => {
    let config = {
      serviceName: 'ServiceTest',
      collection: database.collection('dbtests'),
    };

    let objInfo = {
      name: 'name',
      schools: ['s1', 's2', 's3', 's4'],
    };

    // post
    let res = await DBOpsUtils.post(config, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 201,
      value: {
        name: 'name',
        schools: ['s1', 's2', 's3', 's4'],
        id: res.value.id,
        createdTimestamp: res.value.createdTimestamp,
        lastModifiedTimestamp: res.value.lastModifiedTimestamp,
        modifiedCount: 1,
        _id: res.value._id,
      },
      time: res.time,
    });

    // check with get one
    let objID = res.value.id;
    let resGetOne = await DBOpsUtils.getOne(config, objID, { _id: 0 }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(resGetOne, null, 2)}\n`);
    chai.expect(resGetOne).to.deep.equal({
      status: 200,
      value: {
        name: 'name',
        schools: ['s1', 's2', 's3', 's4'],
        id: res.value.id,
        createdTimestamp: res.value.createdTimestamp,
        lastModifiedTimestamp: res.value.lastModifiedTimestamp,
        modifiedCount: 1,
      },
      time: resGetOne.time,
    });

    // check with get all
    let resGetAll = await DBOpsUtils.getAll(config, { filter: {}, projection: { _id: 0 } }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(resGetAll, null, 2)}\n`);
    chai.expect(resGetAll).to.deep.equal({
      status: 200,
      value: [
        {
          name: 'name',
          schools: ['s1', 's2', 's3', 's4'],
          id: res.value.id,
          createdTimestamp: res.value.createdTimestamp,
          lastModifiedTimestamp: res.value.lastModifiedTimestamp,
          modifiedCount: 1,
        },
      ],
      time: resGetAll.time,
    });

    // check with get all by ids
    let resGetAllByIDs = await DBOpsUtils.getAllByIDs(config, [objID], { _id: 0 }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(resGetAllByIDs, null, 2)}\n`);
    chai.expect(resGetAllByIDs).to.deep.equal({
      status: 200,
      value: [
        {
          name: 'name',
          schools: ['s1', 's2', 's3', 's4'],
          id: res.value.id,
          createdTimestamp: res.value.createdTimestamp,
          lastModifiedTimestamp: res.value.lastModifiedTimestamp,
          modifiedCount: 1,
        },
      ],
      time: resGetAllByIDs.time,
    });

    // check with get all count
    let resGetCount = await DBOpsUtils.getAllCount(config, { filter: {}, projection: { _id: 0 } }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(resGetCount, null, 2)}\n`);
    chai.expect(resGetCount).to.deep.equal({
      status: 200,
      value: 1,
      time: resGetCount.time,
    });
  }).timeout(10000);

  /**
   * operations on several objects: postAll inserts them, putAll changes the ones of a filter
   */
  it('should operations postAll and putAll', async () => {
    const config = { serviceName: 'ServiceTest', collection: database.collection('dbtests') };

    // post all
    const objs = [
      { id: 'id1', name: 'Jane Smith', status: 'pending' },
      { id: 'id2', name: 'John Brown', status: 'pending' },
      { id: 'id3', name: 'Emily Clark', status: 'active' },
    ];
    const resPost = await DBOpsUtils.postAll(config, objs, _ctx);
    chai.expect(resPost.status).to.equal(201);
    chai.expect(resPost.value.map((obj) => obj.modifiedCount)).to.deep.equal([1, 1, 1]);

    // put all: only the pending ones, each change is counted
    const resPut = await DBOpsUtils.putAll(config, { filter: { status: 'pending' } }, { status: 'disabled' }, _ctx);
    chai.expect(resPut.value).to.equal(2);
    const resGetAll = await DBOpsUtils.getAll(config, { filter: {}, projection: { _id: 0 }, sort: { id: 1 } }, _ctx);
    chai.expect(resGetAll.value.map((obj) => [obj.id, obj.status, obj.modifiedCount])).to.deep.equal([
      ['id1', 'disabled', 2],
      ['id2', 'disabled', 2],
      ['id3', 'active', 1],
    ]);

    // an id that is used already: a conflict
    const resConflict = await DBOpsUtils.postAll(config, [{ id: 'id4', _id: resPost.value[0]._id }], _ctx);
    chai.expect(resConflict.status).to.equal(409);
  }).timeout(10000);

  /**
   * put with fields that never go back (max); the object before the change when the config asks it
   */
  it('should put with max', async () => {
    const collection = database.collection('dbtests');
    const config = { serviceName: 'ServiceTest', collection };
    await collection.insertOne({ id: 'id1', name: 'Jane Smith', percentage: 40, modifiedCount: 1 });
    const projection = { _id: 0, percentage: 1, modifiedCount: 1 };

    // a smaller value changes nothing, but the write is counted
    let res = await DBOpsUtils.put(config, 'id1', {}, projection, _ctx, { max: { percentage: 30 } });
    chai.expect(res.value).to.deep.equal({ percentage: 40, modifiedCount: 2 });

    // a greater value
    const options = { max: { percentage: 60.5 } };
    res = await DBOpsUtils.put(config, 'id1', { name: 'Jane Brown' }, projection, _ctx, options);
    chai.expect(res.value).to.deep.equal({ percentage: 60.5, modifiedCount: 3 });

    // the object before the change
    const configBefore = { ...config, returnDocument: 'before' };
    res = await DBOpsUtils.put(configBefore, 'id1', {}, projection, _ctx, { max: { percentage: 100 } });
    chai.expect(res.value).to.deep.equal({ percentage: 60.5, modifiedCount: 3 });
    const resGetOne = await DBOpsUtils.getOne(config, 'id1', projection, _ctx);
    chai.expect(resGetOne.value).to.deep.equal({ percentage: 100, modifiedCount: 4 });
  }).timeout(10000);

  /**
   * operations delete
   */
  it('should operations delete', async () => {
    let config = {
      serviceName: 'ServiceTest',
      collection: database.collection('dbtests'),
    };

    let objInfo = {
      name: 'name',
      schools: ['s1', 's2', 's3', 's4'],
    };

    // initial
    let resGetCount = await DBOpsUtils.getAllCount(config, { filter: {}, projection: { _id: 0 } }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(resGetCount, null, 2)}\n`);
    chai.expect(resGetCount).to.deep.equal({
      status: 200,
      value: 0,
      time: resGetCount.time,
    });

    // post
    let res = await DBOpsUtils.post(config, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 201,
      value: {
        name: 'name',
        schools: ['s1', 's2', 's3', 's4'],
        id: res.value.id,
        createdTimestamp: res.value.createdTimestamp,
        lastModifiedTimestamp: res.value.lastModifiedTimestamp,
        modifiedCount: 1,
        _id: res.value._id,
      },
      time: res.time,
    });

    // check with get all count
    resGetCount = await DBOpsUtils.getAllCount(config, { filter: {}, projection: { _id: 0 } }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(resGetCount, null, 2)}\n`);
    chai.expect(resGetCount).to.deep.equal({
      status: 200,
      value: 1,
      time: resGetCount.time,
    });

    // delete
    let objID = res.value.id;
    res = await DBOpsUtils.delete(config, objID, { _id: 0 }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        name: 'name',
        schools: ['s1', 's2', 's3', 's4'],
        id: res.value.id,
        createdTimestamp: res.value.createdTimestamp,
        lastModifiedTimestamp: res.value.lastModifiedTimestamp,
        modifiedCount: 1,
      },
      time: res.time,
    });

    // check with get all count
    resGetCount = await DBOpsUtils.getAllCount(config, { filter: {}, projection: { _id: 0 } }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(resGetCount, null, 2)}\n`);
    chai.expect(resGetCount).to.deep.equal({
      status: 200,
      value: 0,
      time: resGetCount.time,
    });
  }).timeout(10000);

  /**
   * operations put
   */
  it('should operations put', async () => {
    let config = {
      serviceName: 'ServiceTest',
      collection: database.collection('dbtests'),
    };

    let objInfo = {
      name: 'name',
      schools: ['s1', 's2', 's3', 's4'],
    };

    // post
    let res = await DBOpsUtils.post(config, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 201,
      value: {
        name: 'name',
        schools: ['s1', 's2', 's3', 's4'],
        id: res.value.id,
        createdTimestamp: res.value.createdTimestamp,
        lastModifiedTimestamp: res.value.lastModifiedTimestamp,
        modifiedCount: 1,
        _id: res.value._id,
      },
      time: res.time,
    });

    // put
    let objID = res.value.id;
    let putInfo = {
      key: 'value',
    };
    res = await DBOpsUtils.put(config, objID, putInfo, { _id: 0 }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        id: res.value.id,
        name: 'name',
        schools: ['s1', 's2', 's3', 's4'],
        key: 'value',
        createdTimestamp: res.value.createdTimestamp,
        lastModifiedTimestamp: res.value.lastModifiedTimestamp,
        modifiedCount: 2,
      },
      time: res.time,
    });
  }).timeout(10000);

  /**
   * operations patch set & unset
   */
  it('should operations patch set & unset', async () => {
    let config = {
      serviceName: 'ServiceTest',
      collection: database.collection('dbtests'),
    };

    let objInfo = {
      name: 'name',
      schools: ['s1', 's2', 's3', 's4'],
    };

    // post
    let res = await DBOpsUtils.post(config, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // patch
    let objID = res.value.id;
    let patchInfo = {
      set: {
        key: 'value',
      },
      unset: ['schools'],
    };
    res = await DBOpsUtils.patch(config, objID, patchInfo, { _id: 0 }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        id: res.value.id,
        name: 'name',
        key: 'value',
        createdTimestamp: res.value.createdTimestamp,
        lastModifiedTimestamp: res.value.lastModifiedTimestamp,
        modifiedCount: 2,
      },
      time: res.time,
    });
  }).timeout(10000);

  /**
   * operations patch remove simple array
   */
  it('should operations patch remove simple array', async () => {
    let config = {
      serviceName: 'ServiceTest',
      collection: database.collection('dbtests'),
    };

    let objInfo = {
      name: 'name',
      schools: ['s1', 's2', 's3', 's4'],
    };

    // post
    let res = await DBOpsUtils.post(config, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // patch
    let objID = res.value.id;
    let patchInfo = {
      remove: {
        schools: ['s1', 's3'],
      },
    };
    res = await DBOpsUtils.patch(config, objID, patchInfo, { _id: 0 }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        id: res.value.id,
        name: 'name',
        schools: ['s2', 's4'],
        createdTimestamp: res.value.createdTimestamp,
        lastModifiedTimestamp: res.value.lastModifiedTimestamp,
        modifiedCount: 2,
      },
      time: res.time,
    });
  }).timeout(10000);

  /**
   * operations patch remove array of objects
   */
  it('should operations patch remove array of objects', async () => {
    let config = {
      serviceName: 'ServiceTest',
      collection: database.collection('dbtests'),
    };

    let objInfo = {
      name: 'name',
      schools: [
        {
          id: 's1',
          name: 's1',
          roles: ['role1', 'role2'],
        },
        {
          id: 's2',
          name: 's2',
          roles: ['role1', 'role2'],
        },
        {
          id: 's3',
          name: 's3',
          roles: ['role1', 'role2'],
        },
        {
          id: 's4',
          name: 's4',
          roles: ['role1', 'role2'],
        },
      ],
    };

    // post
    let res = await DBOpsUtils.post(config, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // patch
    let objID = res.value.id;
    let patchInfo = {
      remove: {
        schools: [
          {
            id: 's1',
          },
          {
            id: 's2',
            name: 'name2', // this will be ignored because id exists
          },
          {
            name: 's3', // this will be taken into consideration
          },
        ],
      },
    };
    res = await DBOpsUtils.patch(config, objID, patchInfo, { _id: 0 }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        id: res.value.id,
        name: 'name',
        schools: [
          {
            id: 's4',
            name: 's4',
            roles: ['role1', 'role2'],
          },
        ],
        createdTimestamp: res.value.createdTimestamp,
        lastModifiedTimestamp: res.value.lastModifiedTimestamp,
        modifiedCount: 2,
      },
      time: res.time,
    });
  }).timeout(10000);

  /**
   * operations patch remove nested array
   */
  it('should operations patch remove nested array', async () => {
    let config = {
      serviceName: 'ServiceTest',
      collection: database.collection('dbtests'),
    };

    let objInfo = {
      name: 'name',
      schools: [
        {
          id: 's1',
          name: 's1',
          roles: ['role1', 'role2'],
        },
        {
          id: 's2',
          name: 's2',
          roles: ['role1', 'role2', 'role3'],
        },
        {
          id: 's3',
          name: 's3',
        },
        {
          id: 'schooldid4',
          name: 'name4',
          roles: ['role1', 'role2', 'role3', 'role4'],
          principals: [
            {
              id: 'principal1',
              name: 'principal1',
            },
          ],
          building: [
            {
              id: 'b1',
              tags: ['t1', 't2', 't3'],
            },
            {
              id: 'b2',
              tags: ['t1'],
            },
          ],
          classes: [
            {
              id: 'c1',
              tags: ['c1', 'c2', 'c3'],
            },
            {
              id: 'c2',
              tags: ['c1', 'c2'],
            },
          ],
        },
      ],
    };

    // post
    let res = await DBOpsUtils.post(config, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // patch
    let objID = res.value.id;
    let patchInfo = {
      remove: {
        schools: [
          {
            id: 's2',
            roles: ['role1', 'role2'],
          },
          {
            id: 'schooldid4',
            name: 'name4', // this will be ignored because id exists
            roles: ['role3', 'role4'],
            principals: [
              {
                name: 'principal1',
              },
            ],
            building: [
              {
                id: 'b1',
                tags: ['t1', 't2'],
              },
              {
                id: 'b2',
              },
            ],
            classes: [
              {
                tags: ['c1', 'c2'],
              },
            ],
          },
        ],
      },
    };
    res = await DBOpsUtils.patch(config, objID, patchInfo, { _id: 0 }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        id: res.value.id,
        name: 'name',
        schools: [
          {
            id: 's1',
            name: 's1',
            roles: ['role1', 'role2'],
          },
          {
            id: 's2',
            name: 's2',
            roles: ['role3'],
          },
          {
            id: 's3',
            name: 's3',
          },
          {
            id: 'schooldid4',
            name: 'name4',
            roles: ['role1', 'role2'],
            principals: [],
            building: [
              {
                id: 'b1',
                tags: ['t3'],
              },
            ],
            classes: [
              {
                id: 'c1',
                tags: ['c3'],
              },
              {
                id: 'c2',
                tags: [],
              },
            ],
          },
        ],
        createdTimestamp: res.value.createdTimestamp,
        lastModifiedTimestamp: res.value.lastModifiedTimestamp,
        modifiedCount: 2,
      },
      time: res.time,
    });
  }).timeout(10000);

  /**
   * operations patch add simple array
   */
  it('should operations patch add simple array', async () => {
    let config = {
      serviceName: 'ServiceTest',
      collection: database.collection('dbtests'),
    };

    let objInfo = {
      name: 'name',
      schools: ['s1', 's2'],
    };

    // post
    let res = await DBOpsUtils.post(config, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // patch
    let objID = res.value.id;
    let patchInfo = {
      add: {
        schools: ['s3', 's4'],
      },
    };
    res = await DBOpsUtils.patch(config, objID, patchInfo, { _id: 0 }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        id: res.value.id,
        name: 'name',
        schools: ['s1', 's2', 's3', 's4'],
        createdTimestamp: res.value.createdTimestamp,
        lastModifiedTimestamp: res.value.lastModifiedTimestamp,
        modifiedCount: 2,
      },
      time: res.time,
    });
  }).timeout(10000);

  /**
   * operations patch add array of objects
   */
  it('should operations patch add array of objects', async () => {
    let config = {
      serviceName: 'ServiceTest',
      collection: database.collection('dbtests'),
    };

    let objInfo = {
      name: 'name',
      schools: [
        {
          id: 's1',
          name: 's1',
        },
      ],
    };

    // post
    let res = await DBOpsUtils.post(config, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // patch
    let objID = res.value.id;
    let patchInfo = {
      add: {
        schools: [
          {
            id: 's1',
            name: 'name1',
          },
          {
            id: 's2',
            name: 'name2',
          },
        ],
      },
    };
    res = await DBOpsUtils.patch(config, objID, patchInfo, { _id: 0 }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        id: res.value.id,
        name: 'name',
        schools: [
          {
            id: 's1',
            name: 'name1',
          },
          {
            id: 's2',
            name: 'name2',
          },
        ],
        createdTimestamp: res.value.createdTimestamp,
        lastModifiedTimestamp: res.value.lastModifiedTimestamp,
        modifiedCount: 2,
      },
      time: res.time,
    });
  }).timeout(10000);

  /**
   * operations patch add nested arrays
   */
  it('should operations patch add nested arrays', async () => {
    let config = {
      serviceName: 'ServiceTest',
      collection: database.collection('dbtests'),
    };

    let objInfo = {
      name: 'name',
      schools: [
        {
          id: 's1',
          name: 's1',
          roles: ['role1'],
        },
        {
          id: 'schoolid4',
          name: 's4',
          principals: [
            {
              name: 'principal1',
            },
          ],
        },
      ],
    };

    // post
    let res = await DBOpsUtils.post(config, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // patch
    let objID = res.value.id;
    let patchInfo = {
      add: {
        schools: [
          {
            id: 's1',
            name: 'name1',
            roles: ['role2', 'role3'],
          },
          {
            id: 'schoolid4',
            name: 'name4',
            principals: [
              {
                name: 'principal2',
              },
            ],
          },
        ],
      },
    };
    res = await DBOpsUtils.patch(config, objID, patchInfo, { _id: 0 }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        id: res.value.id,
        name: 'name',
        schools: [
          {
            id: 's1',
            name: 'name1',
            roles: ['role1', 'role2', 'role3'],
          },
          {
            id: 'schoolid4',
            name: 'name4',
            principals: [
              {
                name: 'principal1',
              },
              {
                name: 'principal2',
              },
            ],
          },
        ],
        createdTimestamp: res.value.createdTimestamp,
        lastModifiedTimestamp: res.value.lastModifiedTimestamp,
        modifiedCount: 2,
      },
      time: res.time,
    });
  }).timeout(10000);

  /**
   * operations updateManyReferences array
   */
  it('should updateManyReferences array', async () => {
    let config = {
      serviceName: 'ServiceTest',
      collection: database.collection('dbtests'),
    };

    let objInfo = {
      name: 'name',
      schools: [
        {
          id: 's1',
          name: 's1',
        },
        {
          id: 's2',
          name: 's2',
        },
      ],
    };

    // post
    let res = await DBOpsUtils.post(config, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // patch
    let objID = res.value.id;
    let refInfo = {
      id: 's1',
      name: 'name1',
    };
    res = await DBOpsUtils.updateManyReferences(config, { fieldName: 'schools[]' }, refInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    res = await DBOpsUtils.getOne(config, objID, { _id: 0 }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        id: res.value.id,
        name: 'name',
        schools: [
          {
            id: 's1',
            name: 'name1',
          },
          {
            id: 's2',
            name: 's2',
          },
        ],
        createdTimestamp: res.value.createdTimestamp,
        lastModifiedTimestamp: res.value.lastModifiedTimestamp,
        modifiedCount: 2,
      },
      time: res.time,
    });
  }).timeout(10000);

  /**
   * operations updateManyReferences non-array
   */
  it('should updateManyReferences non-array', async () => {
    let config = {
      serviceName: 'ServiceTest',
      collection: database.collection('dbtests'),
    };

    let objInfo = {
      name: 'name',
      school: {
        id: 's1',
        name: 's1',
      },
    };

    // post
    let res = await DBOpsUtils.post(config, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // patch
    let objID = res.value.id;
    let refInfo = {
      id: 's1',
      name: 'name1',
    };
    res = await DBOpsUtils.updateManyReferences(config, { fieldName: 'school' }, refInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    res = await DBOpsUtils.getOne(config, objID, { _id: 0 }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        id: res.value.id,
        name: 'name',
        school: {
          id: 's1',
          name: 'name1',
        },
        createdTimestamp: res.value.createdTimestamp,
        lastModifiedTimestamp: res.value.lastModifiedTimestamp,
        modifiedCount: 2,
      },
      time: res.time,
    });
  }).timeout(10000);

  /**
   * updateManyReferences of a single referenced object with a modifiedCount and a createdTimestamp: only the older
   * referenced objects are updated (the same object with a smaller or missing modifiedCount, or an object with the same
   * id created again)
   */
  it('should updateManyReferences only the older objects of a single reference', async () => {
    // the objects that reference the user U1 (created on 2026-11-01, now at its 5th change)
    const config = { serviceName: 'ServiceTest', collection: database.collection('dbtests') };
    const created = '2026-11-01T10:00:00.000Z';
    await database.collection('dbtests').insertMany([
      { id: 'O1', user: { id: 'U1', name: 'Old Name', createdTimestamp: created, modifiedCount: 3 } },
      { id: 'O2', user: { id: 'U1', name: 'Same Name', createdTimestamp: created, modifiedCount: 5 } },
      { id: 'O3', user: { id: 'U1', name: 'Newer Name', createdTimestamp: created, modifiedCount: 7 } },
      {
        id: 'O4',
        user: { id: 'U1', name: 'Earlier Account', createdTimestamp: '2026-01-01T10:00:00.000Z', modifiedCount: 9 },
      },
      { id: 'O5', user: { id: 'U1', name: 'No Count' } },
      { id: 'O6', user: { id: 'U2', name: 'Other User', createdTimestamp: created, modifiedCount: 1 } },
    ]);

    // update the referenced U1
    const objInfo = { id: 'U1', name: 'John Smith', createdTimestamp: created, modifiedCount: 5 };
    const res = await DBOpsUtils.updateManyReferences(config, { fieldName: 'user' }, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check: the older referenced user, the one of the earlier account and the one without a count
    chai.expect(res.status).to.equal(200);
    chai.expect(res.value).to.equal(3);
    chai.expect(res.ids.sort()).to.deep.equal(['O1', 'O4', 'O5']);

    // check the stored referenced objects
    const objects = await database
      .collection('dbtests')
      .find({})
      .project({ _id: 0, id: 1, user: 1 })
      .sort({ id: 1 })
      .toArray();
    chai.expect(objects).to.deep.equal([
      { id: 'O1', user: { id: 'U1', name: 'John Smith', createdTimestamp: created, modifiedCount: 5 } },
      { id: 'O2', user: { id: 'U1', name: 'Same Name', createdTimestamp: created, modifiedCount: 5 } },
      { id: 'O3', user: { id: 'U1', name: 'Newer Name', createdTimestamp: created, modifiedCount: 7 } },
      { id: 'O4', user: { id: 'U1', name: 'John Smith', createdTimestamp: created, modifiedCount: 5 } },
      { id: 'O5', user: { id: 'U1', name: 'John Smith', createdTimestamp: created, modifiedCount: 5 } },
      { id: 'O6', user: { id: 'U2', name: 'Other User', createdTimestamp: created, modifiedCount: 1 } },
    ]);
  }).timeout(10000);

  /**
   * updateManyReferences of a reference with translated fields (translations: user.status): the translations of the
   * referenced object are written with it (_lang_en.user.status), the other translations of the object are kept
   */
  it('should updateManyReferences with the translations of the referenced object', async () => {
    // the object that references the user U1, with its own translations
    const config = { serviceName: 'ServiceTest', collection: database.collection('dbtests') };
    await database.collection('dbtests').insertOne({
      id: 'O1',
      status: 'active',
      user: { id: 'U1', name: 'Jane Smith', status: 'pending', modifiedCount: 1 },
      _lang_en: { status: 'Active', user: { status: 'Pending' } },
      _lang_ro: { status: 'Activ', user: { status: 'În așteptare' } },
    });

    // update the referenced U1: it is active
    const ref = { fieldName: 'user', translations: ['status'] };
    const objInfo = { id: 'U1', name: 'Jane Smith', status: 'active', modifiedCount: 2 };
    const res = await DBOpsUtils.updateManyReferences(config, ref, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check: the referenced user, with the translations of its status, and the translations of the object
    chai.expect(res.ids).to.deep.equal(['O1']);
    const object = await database
      .collection('dbtests')
      .findOne({ id: 'O1' }, { projection: { _id: 0, user: 1, _lang_en: 1, _lang_ro: 1 } });
    chai.expect(object).to.deep.equal({
      user: { id: 'U1', name: 'Jane Smith', status: 'active', modifiedCount: 2 },
      _lang_en: { status: 'Active', user: { status: 'Active' } },
      _lang_ro: { status: 'Activ', user: { status: 'Activ' } },
    });
  }).timeout(10000);

  /**
   * updateManyReferences of the referenced objects in an array with a modifiedCount: only the older ones are updated,
   * the other referenced objects of the same array are not changed
   */
  it('should updateManyReferences only the older objects in an array', async () => {
    // the objects that reference the school S1 (at its 4th change) next to S2
    const config = { serviceName: 'ServiceTest', collection: database.collection('dbtests') };
    const created = '2026-11-01T10:00:00.000Z';
    await database.collection('dbtests').insertMany([
      {
        id: 'O1',
        schools: [
          { id: 'S1', name: 'Old School', createdTimestamp: created, modifiedCount: 2 },
          { id: 'S2', name: 'Other School', createdTimestamp: created, modifiedCount: 1 },
        ],
      },
      { id: 'O2', schools: [{ id: 'S1', name: 'Newer School', createdTimestamp: created, modifiedCount: 6 }] },
    ]);

    // update the referenced S1
    const objInfo = { id: 'S1', name: 'Central School', createdTimestamp: created, modifiedCount: 4 };
    const res = await DBOpsUtils.updateManyReferences(config, { fieldName: 'schools[]' }, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check: only O1 references an older S1
    chai.expect(res.status).to.equal(200);
    chai.expect(res.ids).to.deep.equal(['O1']);

    // check the stored referenced objects
    const objects = await database
      .collection('dbtests')
      .find({})
      .project({ _id: 0, id: 1, schools: 1 })
      .sort({ id: 1 })
      .toArray();
    chai.expect(objects).to.deep.equal([
      {
        id: 'O1',
        schools: [
          { id: 'S1', name: 'Central School', createdTimestamp: created, modifiedCount: 4 },
          { id: 'S2', name: 'Other School', createdTimestamp: created, modifiedCount: 1 },
        ],
      },
      { id: 'O2', schools: [{ id: 'S1', name: 'Newer School', createdTimestamp: created, modifiedCount: 6 }] },
    ]);
  }).timeout(10000);

  /**
   * updateManyReferences of the referenced objects inside the elements of an array (schedules[].location) with a
   * modifiedCount: only the older ones are updated, also when an element of the same array references a newer one
   */
  it('should updateManyReferences only the older objects inside an array', async () => {
    // an object with two schedules: the first one references an older location L1, the second one a newer L1
    const config = { serviceName: 'ServiceTest', collection: database.collection('dbtests') };
    const created = '2026-11-01T10:00:00.000Z';
    await database.collection('dbtests').insertOne({
      id: 'O1',
      schedules: [
        { id: 'SC1', location: { id: 'L1', name: 'Old Room', createdTimestamp: created, modifiedCount: 1 } },
        { id: 'SC2', location: { id: 'L1', name: 'Newer Room', createdTimestamp: created, modifiedCount: 6 } },
      ],
    });

    // update the referenced L1
    const objInfo = { id: 'L1', name: 'Main Room', createdTimestamp: created, modifiedCount: 3 };
    const res = await DBOpsUtils.updateManyReferences(config, { fieldName: 'schedules[].location' }, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res.status).to.equal(200);
    chai.expect(res.ids).to.deep.equal(['O1']);

    // check the stored referenced objects: only the older one changed
    const object = await database.collection('dbtests').findOne({ id: 'O1' }, { projection: { _id: 0, schedules: 1 } });
    chai.expect(object).to.deep.equal({
      schedules: [
        { id: 'SC1', location: { id: 'L1', name: 'Main Room', createdTimestamp: created, modifiedCount: 3 } },
        { id: 'SC2', location: { id: 'L1', name: 'Newer Room', createdTimestamp: created, modifiedCount: 6 } },
      ],
    });
  }).timeout(10000);

  /**
   * updateManyReferences when no referenced object is older (a change that comes back through a cycle of
   * notifications): nothing is updated
   */
  it('should updateManyReferences nothing when no referenced object is older', async () => {
    // an object that references the same version
    const config = { serviceName: 'ServiceTest', collection: database.collection('dbtests') };
    const created = '2026-11-01T10:00:00.000Z';
    await database.collection('dbtests').insertOne({
      id: 'O1',
      modifiedCount: 1,
      user: { id: 'U1', name: 'John Smith', createdTimestamp: created, modifiedCount: 5 },
    });

    // update with the same version
    const objInfo = { id: 'U1', name: 'John Smith', createdTimestamp: created, modifiedCount: 5 };
    const res = await DBOpsUtils.updateManyReferences(config, { fieldName: 'user' }, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check: nothing updated, the object is not changed (its modifiedCount too)
    chai.expect(res.value).to.equal(0);
    chai.expect(res.ids).to.deep.equal([]);
    const object = await database.collection('dbtests').findOne({ id: 'O1' }, { projection: { _id: 0 } });
    chai.expect(object).to.deep.equal({
      id: 'O1',
      modifiedCount: 1,
      user: { id: 'U1', name: 'John Smith', createdTimestamp: created, modifiedCount: 5 },
    });
  }).timeout(10000);

  /**
   * updateManyReferences checks the version again in its write: a newer referenced object written by another request
   * after the objects to update were read is not overwritten (the older notification changes only the referenced
   * objects still older)
   */
  it('should updateManyReferences not overwrite a newer object written after the read', async () => {
    // two objects that reference an older user U1
    const collection = database.collection('dbtests');
    const created = '2026-11-01T10:00:00.000Z';
    await collection.insertMany([
      { id: 'O1', user: { id: 'U1', name: 'Old Name', createdTimestamp: created, modifiedCount: 3 } },
      { id: 'O2', user: { id: 'U1', name: 'Old Name', createdTimestamp: created, modifiedCount: 3 } },
    ]);

    // the collection: another request writes a newer U1 in O1 between the read of the objects and the write
    const findOptions = [];
    const concurrentCollection = new Proxy(collection, {
      get: (target, prop) => {
        if (prop === 'find') {
          return (filter, options) => {
            findOptions.push(options);
            return target.find(filter, options);
          };
        }
        if (prop === 'updateMany') {
          return async (...args) => {
            await target.updateOne({ id: 'O1' }, { $set: { 'user.name': 'Newer Name', 'user.modifiedCount': 7 } });
            return target.updateMany(...args);
          };
        }
        const value = target[prop];
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const config = { serviceName: 'ServiceTest', collection: concurrentCollection, maxTimeMS: 30000 };

    // call: the notification of the 5th change of U1
    const objInfo = { id: 'U1', name: 'John Smith', createdTimestamp: created, modifiedCount: 5 };
    const res = await DBOpsUtils.updateManyReferences(config, { fieldName: 'user' }, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check: the objects were read on the primary (the objects written just before in the same request are seen)
    chai.expect(findOptions).to.deep.equal([{ readPreference: 'primary', maxTimeMS: 30000 }]);

    // check: only O2 was written, the newer U1 of O1 is kept
    chai.expect(res.value).to.equal(1);
    const objects = await collection.find({}).project({ _id: 0, id: 1, user: 1 }).sort({ id: 1 }).toArray();
    chai.expect(objects).to.deep.equal([
      { id: 'O1', user: { id: 'U1', name: 'Newer Name', createdTimestamp: created, modifiedCount: 7 } },
      { id: 'O2', user: { id: 'U1', name: 'John Smith', createdTimestamp: created, modifiedCount: 5 } },
    ]);
  }).timeout(10000);

  /**
   * the reads that must see the writes just done ask the primary (the options { readPreference:
   * Constants.ReadPrimary }); the others give no options, the read preference of the client (a secondary may answer);
   * the answer of a conditional write that matched nothing is read on the primary too
   */
  it('should read on the primary the objects just written', async () => {
    // an object that references the user U1
    const collection = database.collection('dbtests');
    await collection.insertOne({ id: 'O1', name: 'Jane Smith', status: 'active', user: { id: 'U1' } });

    // the collection: the options of the reads are kept
    const readOptions = [];
    const recordingCollection = new Proxy(collection, {
      get: (target, prop) => {
        if (['find', 'findOne', 'countDocuments'].includes(prop)) {
          return (filter, options) => {
            readOptions.push({ [prop]: options });
            return target[prop](filter, options);
          };
        }
        const value = target[prop];
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const maxTimeMS = 30000; // the time limit of each call
    const config = { serviceName: 'ServiceTest', collection: recordingCollection, maxTimeMS };
    const projection = { _id: 0, id: 1, name: 1 };
    const readPrimary = { readPreference: DBOpsUtils.Constants.ReadPrimary };

    // call: the reads with and without the primary
    const resOne = await DBOpsUtils.getOne(config, 'O1', projection, _ctx, readPrimary);
    const resIDs = await DBOpsUtils.getAllByIDs(config, ['O1'], projection, _ctx, readPrimary);
    const resCount = await DBOpsUtils.getAllCount(config, { filter: { id: 'O1' } }, _ctx, readPrimary);
    const resAny = await DBOpsUtils.getOne(config, 'O1', projection, _ctx);

    // check: the same object, read where asked
    for (const res of [resOne, resAny]) {
      chai.expect(res.value).to.deep.equal({ id: 'O1', name: 'Jane Smith' });
    }
    chai.expect(resIDs.value).to.deep.equal([{ id: 'O1', name: 'Jane Smith' }]);
    chai.expect(resCount.value).to.equal(1);
    chai
      .expect(readOptions)
      .to.deep.equal([
        { findOne: { projection, readPreference: 'primary', maxTimeMS } },
        { find: { readPreference: 'primary', maxTimeMS } },
        { countDocuments: { readPreference: 'primary', maxTimeMS } },
        { findOne: { projection, maxTimeMS } },
      ]);

    // call: a conditional write that matches nothing
    readOptions.length = 0;
    const resPut = await DBOpsUtils.put(config, 'O1', { status: 'active' }, projection, _ctx, {
      filter: { status: 'pending' },
    });

    // check: 409, decided on the primary
    chai.expect(resPut.status).to.equal(409);
    chai.expect(readOptions).to.deep.equal([{ countDocuments: { limit: 1, readPreference: 'primary', maxTimeMS } }]);
  }).timeout(10000);

  /**
   * every database call carries the time limit of its config (maxTimeMS, the timeout of SMALL_API_DATABASE_LIMITS):
   * the reads, the writes and the updates of the referenced objects
   */
  it('should give every database call its time limit', async () => {
    // an object that references the user U1 and a list of schools
    const collection = database.collection('dbtests');
    await collection.insertOne({ id: 'O1', name: 'Jane Smith', user: { id: 'U1', name: 'John Smith' }, schools: [] });

    // the collection: the options of each call are kept
    const callOptions = [];
    const calls = [
      'find',
      'findOne',
      'countDocuments',
      'distinct',
      'insertOne',
      'insertMany',
      'findOneAndUpdate',
      'findOneAndDelete',
      'updateMany',
      'deleteMany',
      'bulkWrite',
    ];
    const recordingCollection = new Proxy(collection, {
      get: (target, prop) => {
        if (calls.includes(prop)) {
          return (first, ...rest) => {
            const options = rest.at(-1);
            callOptions.push({ call: prop, maxTimeMS: options?.maxTimeMS });
            return target[prop](first, ...rest);
          };
        }
        const value = target[prop];
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const config = { serviceName: 'ServiceTest', collection: recordingCollection, maxTimeMS: 10000 };
    const projection = { _id: 0 };
    const school = { id: 'S1', name: 'North School' };

    // call: a time limit of 10 seconds
    await DBOpsUtils.getAll(config, { filter: {}, projection }, _ctx);
    await DBOpsUtils.getAllCount(config, { filter: {} }, _ctx);
    await DBOpsUtils.getOne(config, 'O1', projection, _ctx);
    await DBOpsUtils.post(config, { id: 'O2', name: 'Mary Jones' }, _ctx);
    await DBOpsUtils.postAll(config, [{ id: 'O3', name: 'David Jones' }], _ctx);
    await DBOpsUtils.put(config, 'O2', { name: 'Mary Brown' }, projection, _ctx, { filter: { name: 'Mary Jones' } });
    await DBOpsUtils.put(config, 'O2', { name: 'Mary Green' }, projection, _ctx, { filter: { name: 'Mary Jones' } });
    await DBOpsUtils.putAll(config, { filter: { id: 'O3' } }, { name: 'David Brown' }, _ctx);
    await DBOpsUtils.patch(config, 'O1', { set: { name: 'Jane Brown' } }, projection, _ctx);
    await DBOpsUtils.addManyReferences(config, ['O1'], { fieldName: 'schools[]' }, school, _ctx);
    await DBOpsUtils.addManyReferences(config, ['O1'], { fieldName: 'user' }, { id: 'U1', name: 'John Brown' }, _ctx);
    await DBOpsUtils.updateManyReferences(config, { fieldName: 'user' }, { id: 'U1', name: 'John Green' }, _ctx);
    await DBOpsUtils.updateManyReferencesID(config, { fieldName: 'user' }, 'U1', 'U2', _ctx);
    await DBOpsUtils.deleteManyReferences(config, { fieldName: 'schools[]' }, school, _ctx);
    await DBOpsUtils.deleteManyReferences(config, { fieldName: 'user' }, { id: 'U2', name: 'John Green' }, _ctx);
    await DBOpsUtils.delete(config, 'O2', projection, _ctx);
    await DBOpsUtils.deleteAll(config, { filter: { id: 'O1' } }, _ctx);

    // check: every call, with the time limit
    chai.expect(callOptions.map((item) => item.call)).to.deep.equal([
      'find', // getAll
      'countDocuments', // getAllCount
      'findOne', // getOne
      'insertOne', // post
      'insertMany', // postAll
      'findOneAndUpdate', // put
      'findOneAndUpdate', // put that matches nothing
      'countDocuments', // its answer: 409
      'updateMany', // putAll
      'bulkWrite', // patch
      'findOneAndUpdate',
      'updateMany', // addManyReferences, array
      'updateMany', // addManyReferences, single reference
      'find', // updateManyReferences
      'updateMany',
      'find', // updateManyReferencesID
      'updateMany',
      'find', // deleteManyReferences, array
      'updateMany',
      'find', // deleteManyReferences, single reference
      'updateMany',
      'findOneAndDelete', // delete
      'deleteMany', // deleteAll
    ]);
    for (const item of callOptions) {
      chai.expect(item.maxTimeMS, item.call).to.equal(10000);
    }
  }).timeout(10000);

  /**
   * a database call that runs longer than its time limit is stopped by the database: 503 (the request can be sent
   * again later), without the text of the database
   */
  it('should answer 503 when a database call runs longer than its time limit', async () => {
    // an object, read by a slow query (8 seconds for each object: the call is stopped after 1 second; the time limit of
    // the database follows the clock of the machine, so a clock that is set back by a few seconds during the call, as in
    // a virtual machine, only stops it later)
    const collection = database.collection('dbtests');
    await collection.insertOne({ id: 'O1', name: 'Jane Smith' });
    const config = { serviceName: 'ServiceTest', collection, maxTimeMS: 1000 };
    const slowFilter = { $where: 'sleep(8000) || true' };

    // call: a time limit of 1 second
    const resRead = await DBOpsUtils.getAll(config, { filter: slowFilter, projection: { _id: 0 } }, _ctx);
    const resWrite = await DBOpsUtils.deleteAll(config, { filter: slowFilter }, _ctx);

    // check: stopped, 503, the object is kept
    for (const res of [resRead, resWrite]) {
      chai.expect(res.status).to.equal(503);
      chai.expect(res.error.message).to.equal('The database call ran longer than its time limit');
    }
    const count = await collection.countDocuments({ id: 'O1' });
    chai.expect(count).to.equal(1);
  }).timeout(20000);

  /**
   * updateManyReferencesID: where an object that got another id is referenced, it takes its new id (in an array and
   * inside the elements of an array); the other referenced objects and the other fields are not changed
   */
  it('should updateManyReferencesID the references with the previous id', async () => {
    // a group that references the student old1 next to another one, a schedule with old1 in a schedule of a class
    const config = { serviceName: 'ServiceTest', collection: database.collection('dbtests') };
    await database.collection('dbtests').insertMany([
      {
        id: 'G1',
        students: [
          { id: 'old1', name: 'Jane Smith' },
          { id: 'user2', name: 'John Brown' },
        ],
      },
      { id: 'G2', students: [{ id: 'user2', name: 'John Brown' }] },
    ]);

    // call
    const res = await DBOpsUtils.updateManyReferencesID(config, { fieldName: 'students[]' }, 'old1', 'user1', _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check: only the referenced old1
    chai.expect(res.status).to.equal(200);
    chai.expect(res.ids).to.deep.equal(['G1']);
    const objects = await database
      .collection('dbtests')
      .find({})
      .project({ _id: 0, id: 1, students: 1 })
      .sort({ id: 1 })
      .toArray();
    chai.expect(objects).to.deep.equal([
      {
        id: 'G1',
        students: [
          { id: 'user1', name: 'Jane Smith' },
          { id: 'user2', name: 'John Brown' },
        ],
      },
      { id: 'G2', students: [{ id: 'user2', name: 'John Brown' }] },
    ]);

    // case: no reference with the previous id: nothing changed
    const resNone = await DBOpsUtils.updateManyReferencesID(config, { fieldName: 'students[]' }, 'old1', 'user1', _ctx);
    chai.expect(resNone.value).to.equal(0);
    chai.expect(resNone.ids).to.deep.equal([]);
  }).timeout(10000);

  /**
   * operations deleteManyReferences array
   */
  it('should deleteManyReferences array', async () => {
    let config = {
      serviceName: 'ServiceTest',
      collection: database.collection('dbtests'),
    };

    let objInfo = {
      name: 'name',
      schools: [
        {
          id: 's1',
          name: 's1',
        },
        {
          id: 's2',
          name: 's2',
        },
      ],
    };

    // post
    let res = await DBOpsUtils.post(config, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // patch
    let objID = res.value.id;
    let refInfo = {
      id: 's1',
      name: 'name1',
    };
    res = await DBOpsUtils.deleteManyReferences(config, { fieldName: 'schools[]' }, refInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    res = await DBOpsUtils.getOne(config, objID, { _id: 0 }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        id: res.value.id,
        name: 'name',
        schools: [
          {
            id: 's2',
            name: 's2',
          },
        ],
        createdTimestamp: res.value.createdTimestamp,
        lastModifiedTimestamp: res.value.lastModifiedTimestamp,
        modifiedCount: 2,
      },
      time: res.time,
    });
  }).timeout(10000);

  /**
   * operations deleteManyReferences non-array
   */
  it('should deleteManyReferences non-array', async () => {
    let config = {
      serviceName: 'ServiceTest',
      collection: database.collection('dbtests'),
    };

    let objInfo = {
      name: 'name',
      school: {
        id: 's1',
        name: 's1',
      },
    };

    // post
    let res = await DBOpsUtils.post(config, objInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // patch
    let objID = res.value.id;
    let refInfo = {
      id: 's1',
      name: 'name1',
    };
    res = await DBOpsUtils.deleteManyReferences(config, { fieldName: 'school' }, refInfo, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    res = await DBOpsUtils.getOne(config, objID, { _id: 0 }, _ctx);
    console.log(`\nTest returned: ${JSON.stringify(res, null, 2)}\n`);

    // check
    chai.expect(res).to.deep.equal({
      status: 200,
      value: {
        id: res.value.id,
        name: 'name',
        school: {
          id: 's1',
        },

        createdTimestamp: res.value.createdTimestamp,
        lastModifiedTimestamp: res.value.lastModifiedTimestamp,
        modifiedCount: 2,
      },
      time: res.time,
    });
  }).timeout(10000);

  /**
   * many objects that reference the same one: they are changed some at a time; when they are more than MaxIDs their ids
   * are not read at once, but in the order of the id
   */
  it('should change many references some at a time', async () => {
    const collection = database.collection('dbtests');
    const config = { serviceName: 'ServiceTest', collection };
    await collection.createIndex({ id: 1 }); // as every service has
    const ids = ['O1', 'O2', 'O3', 'O4', 'O5'];
    const getClasses = async () => {
      const objects = await collection.find({}).sort({ id: 1 }).toArray();
      return objects.map(({ classes }) => classes.map(({ id, name }) => `${id} ${name}`).join());
    };

    // 2 objects at a time, 3 updates each time
    sinon.stub(DBOpsUtils.Constants, 'IDsChunkSize').value(2);
    const maxIDs = sinon.stub(DBOpsUtils.Constants, 'MaxIDs');
    const updateMany = sinon.spy(collection, 'updateMany');
    const ref = { fieldName: 'classes[]' };

    for (const value of [5, 4]) {
      maxIDs.value(value);
      await collection.deleteMany();
      const classes = [{ id: 'C1', name: 'Math', modifiedCount: 1 }];
      await collection.insertMany(ids.map((id) => ({ id, classes, modifiedCount: 1 })));
      updateMany.resetHistory();

      // the class has another name
      const objInfo = { id: 'C1', name: 'Physics', modifiedCount: 2 };
      const rUpdate = await DBOpsUtils.updateManyReferences(config, ref, objInfo, _ctx);
      chai.expect([rUpdate.status, rUpdate.value, rUpdate.ids]).to.deep.equal([200, 5, ids]);
      chai.expect(await getClasses()).to.deep.equal(Array(5).fill('C1 Physics'));
      chai.expect(updateMany.callCount).to.equal(3);

      // another id
      const rID = await DBOpsUtils.updateManyReferencesID(config, ref, 'C1', 'C2', _ctx);
      chai.expect([rID.status, rID.value, rID.ids]).to.deep.equal([200, 5, ids]);
      chai.expect(await getClasses()).to.deep.equal(Array(5).fill('C2 Physics'));

      // the class is deleted
      const rDelete = await DBOpsUtils.deleteManyReferences(config, ref, { id: 'C2' }, _ctx);
      chai.expect([rDelete.status, rDelete.value]).to.deep.equal([200, 5]);
      chai.expect(await getClasses()).to.deep.equal(Array(5).fill(''));
      chai.expect(updateMany.callCount).to.equal(9);
    }
  }).timeout(10000);

  /**
   * the references to some objects are set as these objects are now, in one call (putManyReferences): the older ones are
   * updated, the objects that should have a reference get it, the other ones lose it; the objects that have the
   * references are not modified themselves
   */
  it('should put the references to many objects in one call', async () => {
    const collection = database.collection('dbtests');
    const config = { serviceName: 'ServiceTest', collection };
    const ref = { fieldName: 'groups[]' };
    const createdTimestamp = '2026-01-01T00:00:00.000Z';
    const games = { id: 'A', name: 'Games', createdTimestamp, modifiedCount: 4 };
    const chess = { id: 'A', name: 'Chess', createdTimestamp, modifiedCount: 5 };
    const chessLater = { id: 'A', name: 'Chess club', createdTimestamp, modifiedCount: 6 };
    const music = { id: 'B', name: 'Music', createdTimestamp, modifiedCount: 1 };
    const student = { modifiedCount: 1, lastModifiedTimestamp: '2026-02-01T00:00:00.000Z' };
    await collection.insertMany([
      { id: 'emily', ...student, groups: [chessLater] }, // a newer one
      { id: 'jane', ...student, groups: [games, music] }, // an older one
      { id: 'john', ...student, groups: [games] }, // not in the group anymore
      { id: 'mary', ...student }, // new in the group
    ]);
    const getStudents = async () => await collection.find({}).project({ _id: 0 }).sort({ id: 1 }).toArray();

    // the group A has another name, john left it and mary joined it
    const referencedObjs = [
      { objInfo: chess, targetsIDs: ['emily', 'jane', 'mary'] },
      { objInfo: music, targetsIDs: ['jane'] },
    ];
    const res = await DBOpsUtils.putManyReferences(config, ref, referencedObjs, _ctx);
    chai.expect([res.status, res.value]).to.deep.equal([200, 3]);
    const students = [
      { id: 'emily', ...student, groups: [chessLater] },
      { id: 'jane', ...student, groups: [chess, music] },
      { id: 'john', ...student, groups: [] },
      { id: 'mary', ...student, groups: [chess] },
    ];
    chai.expect(await getStudents()).to.deep.equal(students);

    // the same again: nothing is different
    const resAgain = await DBOpsUtils.putManyReferences(config, ref, referencedObjs, _ctx);
    chai.expect([resAgain.status, resAgain.value]).to.deep.equal([200, 0]);

    // only the objects of the filter get or lose a reference: john should get music and jane should lose it, john stays
    const options = { filter: { id: { $ne: 'john' } } };
    const onlyJohn = [{ objInfo: music, targetsIDs: ['john'] }];
    const resFilter = await DBOpsUtils.putManyReferences(config, ref, onlyJohn, _ctx, options);
    chai.expect([resFilter.status, resFilter.value]).to.deep.equal([200, 1]);
    students[1].groups = [chess];
    chai.expect(await getStudents()).to.deep.equal(students);

    // without targetsIDs nobody gets or loses it: the older ones are updated (jane, mary), not the newer one (emily)
    const chessNext = { id: 'A', name: 'Chess school', createdTimestamp, modifiedCount: 6 };
    const resOlder = await DBOpsUtils.putManyReferences(config, ref, [{ objInfo: chessNext }], _ctx);
    chai.expect([resOlder.status, resOlder.value]).to.deep.equal([200, 2]);
    students[1].groups = [chessNext];
    students[3].groups = [chessNext];
    chai.expect(await getStudents()).to.deep.equal(students);

    // several older ones of the same object are one change; the changed objects get a higher modifiedCount, and their
    // ids are returned
    const newGroups = [
      { objInfo: { ...chessNext, name: 'Chess team', modifiedCount: 7 } },
      { objInfo: { ...music, name: 'Songs', modifiedCount: 2 } },
    ];
    await collection.updateOne({ id: 'mary' }, { $push: { groups: music } });
    const changed = { increaseModifiedCount: true };
    const resChanged = await DBOpsUtils.putManyReferences(config, ref, newGroups, _ctx, changed);
    chai
      .expect([resChanged.status, resChanged.value, resChanged.ids])
      .to.deep.equal([200, 3, ['emily', 'jane', 'mary']]);
    const [emily, jane, john, mary] = await getStudents();
    chai.expect(mary.groups.map(({ name }) => name)).to.deep.equal(['Chess team', 'Songs']);
    chai.expect([emily, jane, john, mary].map((obj) => obj.modifiedCount)).to.deep.equal([2, 2, 1, 2]);
    const resUnchanged = await DBOpsUtils.putManyReferences(config, ref, newGroups, _ctx, changed);
    chai.expect([resUnchanged.value, resUnchanged.ids]).to.deep.equal([0, []]);

    // nothing to change
    const resNone = await DBOpsUtils.putManyReferences(config, ref, [], _ctx);
    chai.expect([resNone.status, resNone.value]).to.deep.equal([200, 0]);

    // the database fails
    const failed = { serviceName: 'ServiceTest', collection: { bulkWrite: sinon.stub().rejects(new Error('Failed')) } };
    const resFailed = await DBOpsUtils.putManyReferences(failed, ref, referencedObjs, _ctx);
    chai.expect([resFailed.status, resFailed.error.message]).to.deep.equal([500, 'Failed']);
  }).timeout(10000);

  /**
   * a work on many objects: some of them are read each time (enumAll), and their changes are written in one call
   * (putMany); an object that another request changed after it was read is not overwritten
   */
  it('should read and write many objects in chunks', async () => {
    const collection = database.collection('dbtests');
    const config = { serviceName: 'ServiceTest', collection };
    await collection.createIndex({ id: 1 }); // as every service has
    const ids = ['O1', 'O2', 'O3', 'O4', 'O5'];
    const maxIDs = sinon.stub(DBOpsUtils.Constants, 'MaxIDs');

    for (const value of [5, 4]) {
      maxIDs.value(value);
      await collection.deleteMany();
      const objects = ids.map((id) => ({ id, status: 'active', modifiedCount: 1 }));
      await collection.insertMany([...objects, { id: 'O0', status: 'disabled', modifiedCount: 1 }]);

      const filter = { filter: { status: 'active' }, projection: { _id: 0, id: 1, modifiedCount: 1 } };
      const chunks = [];
      const written = [];
      const iterator = {};
      for (;;) {
        const r = await DBOpsUtils.enumAll(config, filter, iterator, _ctx, { chunkSize: 2 });
        chai.expect(r.status).to.equal(200);
        if (!r.value.length) {
          break;
        }

        chunks.push(r.value.map(({ id }) => id));

        // another request changes O3 meanwhile
        await collection.updateOne({ id: 'O3' }, { $set: { name: 'other' }, $inc: { modifiedCount: 1 } });

        const changes = r.value.map(({ id, modifiedCount }) => ({
          id,
          modifiedCount,
          objInfo: { name: `name ${id}` },
        }));
        const rPut = await DBOpsUtils.putMany(config, changes, _ctx);
        written.push([rPut.status, rPut.value]);
      }

      // check
      chai.expect(chunks).to.deep.equal([['O1', 'O2'], ['O3', 'O4'], ['O5']]);
      chai.expect(written).to.deep.equal([
        [200, 2],
        [200, 1],
        [200, 1],
      ]);
      const objs = await collection.find({}).sort({ id: 1 }).toArray();
      const names = [undefined, 'name O1', 'name O2', 'other', 'name O4', 'name O5'];
      chai.expect(objs.map(({ name }) => name)).to.deep.equal(names);
    }
  }).timeout(10000);

  /**
   * the ids of the objects that have a reference are read only from an index, and not the objects: each reference has an
   * index together with the id (not the user of a student, only one student has it)
   */
  it('should read the ids of the references only from an index', async () => {
    const schoolCtx = { ..._ctx, tenantID: TestConstants.Schools[0].id };
    for (const service of [StudentsService, ProfessorsService, GroupsService, SchedulesService, UsersService]) {
      const { serviceName, collection, references } = await service.getConfig(schoolCtx);
      const fields = references
        .map(({ fieldName }) => fieldName.replaceAll('[]', ''))
        .filter((name) => name !== 'user');
      chai.expect(fields, serviceName).to.not.have.length(0);

      for (const field of fields) {
        // the same read as DbOpsUtils.getIDs, the first time and then after an id
        const filter = { [`${field}.id`]: 'id1' };
        for (const idsFilter of [filter, { $and: [filter, { id: { $gt: 'id2' } }] }]) {
          const read = collection.find(idsFilter).project({ _id: 0, id: 1 }).sort({ id: 1 }).limit(10);
          const { queryPlanner } = await read.explain('queryPlanner');

          // FETCH: the objects are read, COLLSCAN: all of them
          const plan = JSON.stringify(queryPlanner.winningPlan);
          chai.expect(plan, `${serviceName} ${field}`).to.include('IXSCAN');
          chai.expect(plan, `${serviceName} ${field}`).to.not.match(/FETCH|COLLSCAN/);
        }
      }
    }
  }).timeout(10000);

  /**
   * the lists of people sorted by name: a page is read from an index, the objects are not sorted; the people with the
   * same name have the same order in every page
   */
  it('should read the pages of the people sorted by name from an index', async () => {
    const schoolCtx = { ..._ctx, tenantID: TestConstants.Schools[0].id };
    const ids = ['P1', 'P2', 'P3', 'P4'];
    for (const service of [StudentsService, ProfessorsService, AdminsService, UsersService]) {
      const config = await service.getConfig(schoolCtx);
      const { serviceName, collection } = config;

      // 4 people with the same name, the last id first
      const people = [...ids].reverse().map((id) => {
        return { id, name: 'Aaron Test', email: `${id}@testdomain.test`, user: { id, name: 'Aaron Test' } };
      });
      await collection.insertMany(people);

      // read 2 pages, as the UI asks for them: sorted only by the name
      const nameField = service === UsersService ? 'name' : 'user.name';
      const filter = { filter: { [nameField]: 'Aaron Test' }, projection: { _id: 0, id: 1 }, sort: { [nameField]: 1 } };
      const pages = [];
      for (const skip of [0, 2]) {
        const r = await DBOpsUtils.getAll(config, { ...filter, skip, limit: 2 }, _ctx);
        chai.expect(r.status).to.equal(200);
        pages.push(r.value.map(({ id }) => id));
      }
      await collection.deleteMany({ id: { $in: ids } });

      // check
      chai.expect(pages, serviceName).to.deep.equal([
        ['P1', 'P2'],
        ['P3', 'P4'],
      ]);

      // SORT: the objects are sorted in the memory, COLLSCAN: all of them are read
      for (const sort of [{ [nameField]: 1 }, { [nameField]: 1, id: 1 }]) {
        const { queryPlanner } = await collection.find({}).sort(sort).limit(2).explain('queryPlanner');
        const plan = JSON.stringify(queryPlanner.winningPlan);
        chai.expect(plan, serviceName).to.include('IXSCAN');
        chai.expect(plan, serviceName).to.not.match(/"SORT"|COLLSCAN/);
      }
    }
  }).timeout(10000);

  /**
   * the users that have a role in a school: not the ones that have it only in another school, and the database reads only
   * the users that it returns, not all the users of the school
   */
  it('should read only the users that have a role in a school', async () => {
    const { collection } = await UsersService.getConfig(_ctx);
    const getUser = (id, schools) => {
      return { id, name: 'Jane Smith', email: `${id}@testdomain.test`, schools };
    };

    // 3 admins of north, 20 students of north; one more is a student of north and an admin of south
    const north = 'north-school';
    const students = Array.from({ length: 20 }, (_, i) => getUser(`U${i + 10}`, [{ id: north, roles: ['student'] }]));
    const admins = ['U1', 'U2', 'U3'].map((id) => getUser(id, [{ id: north, roles: ['student', 'admin'] }]));
    const adminOfSouth = getUser('U4', [
      { id: north, roles: ['student'] },
      { id: 'south-school', roles: ['admin'] },
    ]);
    await collection.insertMany([...students, ...admins, adminOfSouth]);

    // read them, as the resync of the admins does it (in one process, then in several), 2 at a time
    const spyGetAll = sinon.spy(DBOpsUtils, 'getAll');
    const query = `schools.id=${north}&schools.roles=admin&projection=id`;
    const options = { chunkSize: 2, readPreference: DBOpsUtils.Constants.ReadPrimary };
    const iterator = {};
    const chunks = [];
    for (let i = 0; i < 3; i++) {
      const r = await UsersRest.enumAll(query, iterator, _ctx, options);
      chai.expect(r.status).to.equal(200);
      chunks.push(r.value.map(({ id }) => id));
    }
    const req = { query: `${query}&sort=id` };
    const rInternal = await UsersService.getAllInternalForReq(req, _ctx, options);
    const filters = spyGetAll.args.map(([, filter]) => filter);

    // how the database reads them
    const reads = [];
    for (const { filter, projection, sort, limit } of filters) {
      const read = collection.find(filter).project(projection).sort(sort).limit(limit);
      const { executionStats } = await read.explain('executionStats');
      reads.push([executionStats.nReturned, executionStats.totalDocsExamined]);
    }
    await collection.deleteMany({ 'schools.id': north });

    // check: the found users, and the users that were read
    chai.expect(chunks).to.deep.equal([['U1', 'U2'], ['U3'], []]);
    chai.expect(rInternal.value.data).to.deep.equal([{ id: 'U1' }, { id: 'U2' }, { id: 'U3' }]);
    chai.expect(rInternal.value.meta.count).to.equal(3);
    chai.expect(reads).to.deep.equal([
      [2, 2],
      [1, 1],
      [0, 0],
      [3, 3],
    ]);
  }).timeout(10000);
});
