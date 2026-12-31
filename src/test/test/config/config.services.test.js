const sinon = require('sinon');
const chai = require('chai');

const BaseServiceUtils = require('../../../core/utils/base-service.utils.js');
const RestCommsUtils = require('../../../core/utils/rest-communications.utils.js');

const TestConstants = require('../../test-constants.js');
const ConfigServices = require('../../../services/config.services.js');

const SchoolsConfig = require('../../../services/schools/schools.config.js');
const UsersAuthConfig = require('../../../services/users-auth/users-auth.config.js');
const UsersConfig = require('../../../services/users/users.config.js');
const EventsConfig = require('../../../services/events/events.config.js');
const AdminsConfig = require('../../../services/admins/admins.config.js');
const StudentsConfig = require('../../../services/students/students.config.js');
const ProfessorsConfig = require('../../../services/professors/professors.config.js');
const ClassesConfig = require('../../../services/classes/classes.config.js');
const LocationsConfig = require('../../../services/locations/locations.config.js');
const GroupsConfig = require('../../../services/groups/groups.config.js');
const SchedulesConfig = require('../../../services/schedules/schedules.config.js');
const JobsConfig = require('../../../services/jobs/jobs.config.js');
const ResyncConfig = require('../../../services/resync/resync.config.js');
const CacheConfig = require('../../../services/cache/cache.config.js');

const SchoolsService = require('../../../services/schools/schools.service.js');
const SchoolsDatabase = require('../../../services/schools/schools.database.js');
const SchoolsSetupService = require('../../../services/schools/schools.setup.service.js');
const SchoolsRouter = require('../../../services/schools/schools.router.js');
const UsersAuthService = require('../../../services/users-auth/users-auth.service.js');
const UsersAuthSetupService = require('../../../services/users-auth/users-auth.setup.service.js');
const UsersAuthSessionsDatabase = require('../../../services/users-auth/users-auth.sessions.database.js');
const UsersService = require('../../../services/users/users.service.js');
const UsersDatabase = require('../../../services/users/users.database.js');
const EventsService = require('../../../services/events/events.service.js');
const EventsDatabase = require('../../../services/events/events.database.js');
const AdminsService = require('../../../services/admins/admins.service.js');
const AdminsDatabase = require('../../../services/admins/admins.database.js');
const StudentsService = require('../../../services/students/students.service.js');
const StudentsDatabase = require('../../../services/students/students.database.js');
const ProfessorsService = require('../../../services/professors/professors.service.js');
const ProfessorsDatabase = require('../../../services/professors/professors.database.js');
const ClassesService = require('../../../services/classes/classes.service.js');
const ClassesReferencesService = require('../../../services/classes/classes.references.service.js');
const ClassesDatabase = require('../../../services/classes/classes.database.js');
const ClassesRouter = require('../../../services/classes/classes.router.js');
const LocationsService = require('../../../services/locations/locations.service.js');
const LocationsReferencesService = require('../../../services/locations/locations.references.service.js');
const LocationsDatabase = require('../../../services/locations/locations.database.js');
const LocationsRouter = require('../../../services/locations/locations.router.js');
const GroupsService = require('../../../services/groups/groups.service.js');
const GroupsDatabase = require('../../../services/groups/groups.database.js');
const SchedulesService = require('../../../services/schedules/schedules.service.js');
const SchedulesDatabase = require('../../../services/schedules/schedules.database.js');
const JobsService = require('../../../services/jobs/jobs.service.js');
const JobsDatabase = require('../../../services/jobs/jobs.database.js');
const ResyncService = require('../../../services/resync/resync.service.js');
const ResyncDatabase = require('../../../services/resync/resync.database.js');
const CacheService = require('../../../services/cache/cache.service.js');
const CacheDatabase = require('../../../services/cache/cache.database.js');

const SchoolsRest = require('../../../services/rest/schools.rest.js');
const UsersAuthRest = require('../../../services/rest/users-auth.rest.js');
const UsersRest = require('../../../services/rest/users.rest.js');
const EventsRest = require('../../../services/rest/events.rest.js');
const AdminsRest = require('../../../services/rest/admins.rest.js');
const StudentsRest = require('../../../services/rest/students.rest.js');
const ProfessorsRest = require('../../../services/rest/professors.rest.js');
const ClassesRest = require('../../../services/rest/classes.rest.js');
const LocationsRest = require('../../../services/rest/locations.rest.js');
const GroupsRest = require('../../../services/rest/groups.rest.js');
const SchedulesRest = require('../../../services/rest/schedules.rest.js');
const JobsRest = require('../../../services/rest/jobs.rest.js');
const ResyncRest = require('../../../services/rest/resync.rest.js');

describe('Config Services', function () {
  // all the services, in the order of their start
  const services = [
    SchoolsConfig,
    UsersAuthConfig,
    UsersConfig,
    EventsConfig,
    AdminsConfig,
    StudentsConfig,
    ProfessorsConfig,
    ClassesConfig,
    LocationsConfig,
    GroupsConfig,
    SchedulesConfig,
    JobsConfig,
    ResyncConfig,
  ];
  const names = services.map((service) => service.ServiceName);

  // the first port of the processes in the tests: the port of the api + 100 (SMALL_API_PROCESSES_PORT is not set)
  const firstPort = TestConstants.Port + 100;

  /**
   * init a process of a mode without starting its services (their init and their notifications are stubs), the calls
   * between the services are returned (RestCommsUtils.init is a stub too)
   */
  const initProcess = async (mode, processName) => {
    for (const service of services) {
      sinon.stub(service, 'init').resolves();
      sinon.stub(service, 'initNotifications').resolves();
    }
    sinon.stub(CacheConfig, 'init').resolves();
    const stubComms = sinon.stub(RestCommsUtils, 'init').resolves();

    await ConfigServices.init(mode, processName);
    return stubComms.firstCall.args[0];
  };

  before(async function () {});

  beforeEach(async function () {});

  afterEach(async function () {
    sinon.restore();
    delete process.env.SMALL_API_PROCESSES_HOST;
  });

  after(async function () {
    // this process runs all the services again (alllocal), as at the start of the tests
    await initProcess();
    sinon.restore();
  });

  /**
   * the modes: each one has every service once, in the order of the start (the portal school is setup before the first
   * portal admin)
   */
  it('should have every service once in each mode', async () => {
    for (const [mode, processes] of Object.entries(ConfigServices.Constants.Modes)) {
      // every service, once
      const serviceNames = processes.flatMap((serviceProcess) => serviceProcess.services.map((s) => s.ServiceName));
      chai.expect([...serviceNames].sort(), mode).to.deep.equal([...names].sort());

      // the processes have different names
      const processNames = processes.map((serviceProcess) => serviceProcess.name);
      chai.expect(new Set(processNames).size, mode).to.equal(processNames.length);

      // the schools before users-auth
      chai.expect(serviceNames.indexOf('schools'), mode).to.be.below(serviceNames.indexOf('users-auth'));
    }

    // alllocal: one process with all of them
    chai.expect(ConfigServices.Constants.Modes.alllocal).to.deep.equal([{ name: 'all', services }]);

    // allremote: a process for each one, named after it
    chai
      .expect(ConfigServices.Constants.Modes.allremote.map((serviceProcess) => serviceProcess.name))
      .to.deep.equal(names);

    // clusters: a few processes
    const clusters = ConfigServices.Constants.Modes.clusters.map((serviceProcess) => ({
      name: serviceProcess.name,
      services: serviceProcess.services.map((service) => service.ServiceName),
    }));
    chai.expect(clusters).to.deep.equal([
      { name: 'accounts', services: ['schools', 'users-auth', 'users', 'admins', 'students', 'professors'] },
      { name: 'events', services: ['events', 'jobs', 'resync'] },
      { name: 'classes-locations', services: ['classes', 'locations'] },
      { name: 'groups-schedules', services: ['groups', 'schedules'] },
    ]);
  }).timeout(10000);

  /**
   * the processes of a mode with their ports: one process on the port of the api, several on the ports after the first
   * port of the processes
   */
  it('should get the processes of a mode with their ports', async () => {
    // one process
    const allLocal = ConfigServices.getProcesses('alllocal');
    chai
      .expect(allLocal.map((serviceProcess) => [serviceProcess.name, serviceProcess.host, serviceProcess.port]))
      .to.deep.equal([['all', 'localhost', TestConstants.Port]]);

    // several: one port after the other
    let clusters = ConfigServices.getProcesses('clusters');
    const address = (serviceProcess) => [serviceProcess.name, serviceProcess.host, serviceProcess.port];
    chai.expect(clusters.map(address)).to.deep.equal([
      ['accounts', 'localhost', firstPort],
      ['events', 'localhost', firstPort + 1],
      ['classes-locations', 'localhost', firstPort + 2],
      ['groups-schedules', 'localhost', firstPort + 3],
    ]);

    // in containers: each one on the host named after it
    process.env.SMALL_API_PROCESSES_HOST = '{name}';
    clusters = ConfigServices.getProcesses('clusters');
    chai.expect(clusters.map(address)).to.deep.equal([
      ['accounts', 'accounts', firstPort],
      ['events', 'events', firstPort + 1],
      ['classes-locations', 'classes-locations', firstPort + 2],
      ['groups-schedules', 'groups-schedules', firstPort + 3],
    ]);
    chai.expect(ConfigServices.getProcesses('alllocal')[0].host).to.equal('localhost');
    const allRemote = ConfigServices.getProcesses('allremote');
    chai
      .expect(allRemote.map((serviceProcess) => serviceProcess.port))
      .to.deep.equal(names.map((n, i) => firstPort + i));

    // the modes are not changed
    chai.expect(ConfigServices.Constants.Modes.clusters[0].port).to.equal(undefined);

    // an unknown mode
    chai.expect(ConfigServices.getProcesses('clusterz')).to.equal(undefined);
  }).timeout(10000);

  /**
   * one process of several: only its services are started and called directly, the others over REST, on the port of
   * their process
   */
  it('should init the services of one process and call the others over REST', async () => {
    // call
    const comms = await initProcess('clusters', 'classes-locations');

    // check: only its services started, with their notifications
    for (const service of services) {
      const isLocal = [ClassesConfig, LocationsConfig].includes(service);
      chai.expect(service.init.callCount, service.ServiceName).to.equal(isLocal ? 1 : 0);
      chai.expect(service.initNotifications.callCount, service.ServiceName).to.equal(isLocal ? 1 : 0);
    }
    chai.expect(ClassesConfig.init.calledBefore(LocationsConfig.init)).to.equal(true);
    chai.expect(LocationsConfig.init.calledBefore(ClassesConfig.initNotifications)).to.equal(true);

    // check: its own cache, by its services (none of these two has one)
    chai.expect(CacheConfig.init.args).to.deep.equal([[['classes', 'locations']]]);

    // the direct calls: its services
    chai.expect(comms.local).to.deep.equal({
      classes: ClassesService,
      'classes-internal': { ...ClassesService, ...ClassesReferencesService },
      locations: LocationsService,
      'locations-internal': { ...LocationsService, ...LocationsReferencesService },
    });

    // the REST calls: every service, on the port of its process
    chai.expect(Object.keys(comms.rest)).to.have.length(names.length * 2);
    chai.expect(comms.rest.classes).to.deep.equal({
      protocol: 'http',
      host: 'localhost',
      port: firstPort + 2,
      path: '/api/v1/classes',
    });
    chai.expect(comms.rest['users-auth-internal']).to.deep.equal({
      protocol: 'http',
      host: 'localhost',
      port: firstPort,
      path: '/api/internal_v1/users-auth',
    });
    chai.expect(comms.rest.events.port).to.equal(firstPort + 1);
    chai.expect(comms.rest['schedules-internal'].port).to.equal(firstPort + 3);

    // the service token and the origin of the calls
    chai.expect(comms.issuer).to.equal('SmallApp-Service2Service');
    chai.expect(comms.s2sPass).to.equal(process.env.SMALL_API_S2SPASS);
    chai.expect(comms.origin).to.equal(process.env.SMALL_API_URL);

    // its routes only
    chai.expect(ConfigServices.getRoutes()).to.deep.equal([ClassesRouter, LocationsRouter]);
  }).timeout(10000);

  /**
   * in containers (SMALL_API_PROCESSES_HOST '{name}'): the other processes are called at the host named after them
   */
  it('should call the other processes at their hosts', async () => {
    process.env.SMALL_API_PROCESSES_HOST = '{name}';

    // call
    const comms = await initProcess('clusters', 'classes-locations');

    // check
    chai.expect(comms.rest.classes).to.deep.equal({
      protocol: 'http',
      host: 'classes-locations',
      port: firstPort + 2,
      path: '/api/v1/classes',
    });
    chai.expect(comms.rest['users-internal'].host).to.equal('accounts');
    chai.expect(comms.rest.events.host).to.equal('events');
    chai
      .expect(Object.keys(comms.local))
      .to.deep.equal(['classes', 'classes-internal', 'locations', 'locations-internal']);
  }).timeout(10000);

  /**
   * one process (alllocal): every service is started and called directly
   */
  it('should init all the services in one process', async () => {
    // call
    const comms = await initProcess();

    // check: all started
    for (const service of services) {
      chai.expect(service.init.callCount, service.ServiceName).to.equal(1);
      chai.expect(service.initNotifications.callCount, service.ServiceName).to.equal(1);
    }
    chai.expect(CacheConfig.init.args).to.deep.equal([[names]]); // one cache for all of them

    // the direct calls: every service (users-auth with signup and invite)
    const localServices = [
      SchoolsService,
      UsersAuthService,
      UsersService,
      EventsService,
      AdminsService,
      StudentsService,
      ProfessorsService,
      ClassesService,
      LocationsService,
      GroupsService,
      SchedulesService,
      JobsService,
      ResyncService,
    ];
    chai.expect(Object.keys(comms.local)).to.have.length(names.length * 2);
    names.forEach((name, index) => {
      chai.expect(comms.local[name], name).to.equal(localServices[index]);
      // the internal calls: the service and its references service (the notifications and the resync)
      const referencesService = require(`../../../services/${name}/${name}.references.service.js`);
      chai
        .expect(comms.local[`${name}-internal`], name)
        .to.deep.equal({ ...localServices[index], ...referencesService });
    });

    // the REST calls: every service on the port of the api
    for (const name of Object.keys(comms.rest)) {
      chai.expect(comms.rest[name].port, name).to.equal(TestConstants.Port);
    }

    // all the routes
    chai.expect(ConfigServices.getRoutes()).to.have.length(names.length);
    chai.expect(ConfigServices.getRoutes()[0]).to.equal(SchoolsRouter);
  }).timeout(10000);

  /**
   * an unknown mode or process: the init fails, nothing is started
   */
  it('should fail to init an unknown mode or process', async () => {
    const stubInit = sinon.stub(ClassesConfig, 'init').resolves();

    // call
    let failure = null;
    await ConfigServices.init('clusters', 'unknown').catch((e) => (failure = e));
    chai.expect(failure?.message).to.equal('No process unknown in the mode clusters');

    failure = null;
    await ConfigServices.init('clusterz').catch((e) => (failure = e));
    chai.expect(failure?.message).to.equal('No process undefined in the mode clusterz');

    chai.expect(stubInit.callCount).to.equal(0);
  }).timeout(10000);

  /**
   * the setup of the services of the process: in their order (the portal school before the first portal admin)
   */
  it('should setup the services of the process in their order', async () => {
    // stub
    await initProcess();
    for (const service of services) {
      sinon.stub(service, 'setup').resolves();
    }

    // call
    await ConfigServices.setup();

    // check
    for (const service of services) {
      chai.expect(service.setup.callCount, service.ServiceName).to.equal(1);
    }
    chai.expect(SchoolsConfig.setup.calledBefore(UsersAuthConfig.setup)).to.equal(true);
  }).timeout(10000);

  /**
   * the setup of a process of several: a setup that fails is tried again after a pause (the other processes start at
   * the same time), up to the number of attempts, then its error stops the start
   */
  it('should try the setup again while the other processes start', async () => {
    // stub: the schools fail twice (the other processes do not answer yet)
    await initProcess();
    sinon.stub(ConfigServices.Constants, 'SetupRetryDelay').value(1);
    for (const service of services) {
      sinon.stub(service, 'setup').resolves();
    }
    SchoolsConfig.setup.onFirstCall().rejects(new Error('connect ECONNREFUSED'));
    SchoolsConfig.setup.onSecondCall().rejects(new Error('connect ECONNREFUSED'));

    // call: 3 attempts
    await ConfigServices.setup(3);

    // check: the schools at the third attempt, then the others
    chai.expect(SchoolsConfig.setup.callCount).to.equal(3);
    chai.expect(UsersAuthConfig.setup.callCount).to.equal(1);
    chai.expect(SchoolsConfig.setup.thirdCall.calledBefore(UsersAuthConfig.setup.firstCall)).to.equal(true);

    // call: it fails more times than the attempts, or once with one attempt (one process: no other to wait for)
    for (const attempts of [2, undefined]) {
      SchoolsConfig.setup.reset();
      UsersAuthConfig.setup.resetHistory();
      SchoolsConfig.setup.rejects(new Error('Portal school must remain active'));

      let failure = null;
      await ConfigServices.setup(attempts).catch((e) => (failure = e));

      // check: the error of the last attempt, the next services not set up
      chai.expect(failure?.message).to.equal('Portal school must remain active');
      chai.expect(SchoolsConfig.setup.callCount).to.equal(attempts || 1);
      chai.expect(UsersAuthConfig.setup.callCount).to.equal(0);
    }
  }).timeout(10000);

  /**
   * the setup of a service: the portal school (schools), the first portal admin (users-auth), nothing for the others
   */
  it('should setup the portal school and the first portal admin', async () => {
    // stub
    const stubSchools = sinon.stub(SchoolsSetupService, 'init').resolves(true);
    const stubUsersAuth = sinon.stub(UsersAuthSetupService, 'init').resolves(false);

    // call
    for (const service of services) {
      await service.setup();
    }

    // check
    chai.expect(stubSchools.callCount).to.equal(1);
    chai.expect(stubUsersAuth.callCount).to.equal(1);
  }).timeout(10000);

  /**
   * the init of a service: its databases, then the service
   */
  it('should init the databases of a service, then the service', async () => {
    const cases = [
      { config: SchoolsConfig, databases: [SchoolsDatabase], service: SchoolsService },
      { config: UsersAuthConfig, databases: [UsersAuthSessionsDatabase], service: UsersAuthService },
      { config: UsersConfig, databases: [UsersDatabase], service: UsersService },
      { config: EventsConfig, databases: [EventsDatabase], service: EventsService },
      { config: AdminsConfig, databases: [AdminsDatabase], service: AdminsService },
      { config: StudentsConfig, databases: [StudentsDatabase], service: StudentsService },
      { config: ProfessorsConfig, databases: [ProfessorsDatabase], service: ProfessorsService },
      { config: ClassesConfig, databases: [ClassesDatabase], service: ClassesService },
      { config: LocationsConfig, databases: [LocationsDatabase], service: LocationsService },
      { config: GroupsConfig, databases: [GroupsDatabase], service: GroupsService },
      { config: SchedulesConfig, databases: [SchedulesDatabase], service: SchedulesService },
      { config: JobsConfig, databases: [JobsDatabase], service: JobsService },
      { config: ResyncConfig, databases: [ResyncDatabase], service: ResyncService },
    ];

    for (const { config, databases, service } of cases) {
      // stub
      const stubDatabases = databases.map((database) => sinon.stub(database, 'init').resolves());
      const stubService = sinon.stub(service, 'init').resolves();

      // call
      await config.init();

      // check
      for (const stubDatabase of stubDatabases) {
        chai.expect(stubDatabase.callCount, config.ServiceName).to.equal(1);
        chai.expect(stubDatabase.calledBefore(stubService), config.ServiceName).to.equal(true);
      }
      chai.expect(stubService.callCount, config.ServiceName).to.equal(1);
      sinon.restore();
    }

    // the cache of the process: its database, then the cache of these services
    const stubDatabase = sinon.stub(CacheDatabase, 'init').resolves();
    const stubCache = sinon.stub(CacheService, 'init').resolves();
    await CacheConfig.init(['users']);
    chai.expect(stubDatabase.calledBefore(stubCache)).to.equal(true);
    chai.expect(stubCache.args).to.deep.equal([[['users']]]);
  }).timeout(10000);

  /**
   * the references: the objects of the other services that a service keeps, the same ones in its config, in its service
   * and in its getConfig
   */
  it('should have the references of each service', async () => {
    // the field and the service it points to; the other services have no references
    const cases = [
      { config: UsersConfig, database: UsersDatabase, service: UsersService, references: ['schools[] schools'] },
      { config: AdminsConfig, database: AdminsDatabase, service: AdminsService, references: ['user users'] },
      {
        config: StudentsConfig,
        database: StudentsDatabase,
        service: StudentsService,
        references: ['user users', 'classes[] classes', 'groups[] groups', 'schedules[] schedules'],
      },
      {
        config: ProfessorsConfig,
        database: ProfessorsDatabase,
        service: ProfessorsService,
        references: ['user users', 'classes[] classes', 'schedules[] schedules'],
      },
      {
        config: GroupsConfig,
        database: GroupsDatabase,
        service: GroupsService,
        references: ['students[] students', 'schedules[] schedules'],
      },
      {
        config: SchedulesConfig,
        database: SchedulesDatabase,
        service: SchedulesService,
        references: [
          'class classes',
          'schedules[].location locations',
          'professors[] professors',
          'groups[] groups',
          'students[] students',
        ],
      },
    ];

    for (const { config, database, service, references } of cases) {
      // stub
      sinon.stub(database, 'collection').resolves({});

      // call
      const serviceReferences = service.getReferences();
      const serviceConfig = await service.getConfig({ tenantID: 'school1' });

      // check: the fields, and the same list everywhere
      const lines = serviceReferences.map((ref) => `${ref.fieldName} ${ref.service.Constants.ServiceName}`);
      chai.expect(lines, config.ServiceName).to.deep.equal(references);
      chai.expect(config.getReferences(), config.ServiceName).to.deep.equal(serviceReferences);
      chai.expect(serviceConfig.references, config.ServiceName).to.deep.equal(serviceReferences);
      sinon.restore();
    }

    // the other services: none
    const withReferences = cases.map(({ config }) => config);
    const withoutReferences = services.filter((service) => !withReferences.includes(service));
    for (const config of withoutReferences) {
      chai.expect(config.getReferences(), config.ServiceName).to.deep.equal([]);
    }
  }).timeout(10000);

  /**
   * the notifications: a service subscribes the services that keep its referenced objects, with the fields they keep
   */
  it('should subscribe the services that keep referenced objects', async () => {
    const cases = [
      // the users (the memberships), then the services with a collection for each school (dropped with the school)
      {
        config: SchoolsConfig,
        rest: SchoolsRest,
        subscribers: [
          UsersRest,
          AdminsRest,
          StudentsRest,
          ProfessorsRest,
          ClassesRest,
          LocationsRest,
          GroupsRest,
          SchedulesRest,
          EventsRest,
          JobsRest,
          ResyncRest,
        ],
        fields: [],
      },
      {
        config: UsersConfig,
        rest: UsersRest,
        subscribers: [AdminsRest, StudentsRest, ProfessorsRest, UsersAuthRest],
        fields: ['email', 'schools'],
      },
      {
        config: StudentsConfig,
        rest: StudentsRest,
        subscribers: [GroupsRest, SchedulesRest],
        fields: ['user', 'previousID'],
      },
      { config: ProfessorsConfig, rest: ProfessorsRest, subscribers: [SchedulesRest], fields: ['user', 'previousID'] },
      {
        config: ClassesConfig,
        rest: ClassesRest,
        subscribers: [StudentsRest, ProfessorsRest, SchedulesRest],
        fields: ['description', 'credits', 'required'],
      },
      { config: LocationsConfig, rest: LocationsRest, subscribers: [SchedulesRest], fields: ['address'] },
      {
        config: GroupsConfig,
        rest: GroupsRest,
        subscribers: [StudentsRest, SchedulesRest],
        fields: [], // not its students, they can be very many, and not its schedules, no service keeps them
        fieldsBySubscriber: { schedules: [] },
      },
      {
        config: SchedulesConfig,
        rest: SchedulesRest,
        subscribers: [ProfessorsRest, GroupsRest, StudentsRest],
        fields: ['class', 'schedules', 'professors', 'groups', 'students'],
      },
      { config: UsersAuthConfig, rest: UsersAuthRest, subscribers: [], fields: [] },
      { config: EventsConfig, rest: EventsRest, subscribers: [], fields: [] },
      { config: AdminsConfig, rest: AdminsRest, subscribers: [], fields: [] },
    ];
    for (const { config, rest, subscribers, fields, fieldsBySubscriber } of cases) {
      // stub
      const stubSubscribe = sinon.stub(rest, 'subscribe').resolves({ status: 200, value: true });

      // call
      await config.initNotifications();

      // check: the cache of the users first, only with their versions
      const subscriptions = stubSubscribe.args.map((args) => args[0]);
      if (config === UsersConfig) {
        chai.expect(subscriptions.shift(), config.ServiceName).to.deep.equal({
          callback: CacheService.notification,
          projection: { id: 1, createdTimestamp: 1, modifiedCount: 1 },
        });
      }

      // then the services notified, in this order
      const callbacks = subscriptions.map((subscription) => subscription.callback);
      chai
        .expect(callbacks, config.ServiceName)
        .to.deep.equal(subscribers.map((subscriber) => subscriber.notification));

      // the fields they keep: { id: 1, name: 1, ..., email: 1, schools: 1 }, each one its own projection
      for (const [index, subscription] of subscriptions.entries()) {
        const { ServiceName } = subscribers[index].Constants;
        const projection = { ...BaseServiceUtils.Constants.DefaultProjection };
        (fieldsBySubscriber?.[ServiceName] || fields).forEach((field) => (projection[field] = 1));
        chai.expect(subscription.projection, config.ServiceName).to.deep.equal(projection);

        // its name: a failed notification is saved for this service
        chai.expect(subscription.serviceName, config.ServiceName).to.equal(ServiceName);
      }
      chai.expect(new Set(subscriptions.map((s) => s.projection)).size).to.equal(subscriptions.length);
      sinon.restore();
    }
  }).timeout(10000);
});
