/**
 * Test constants
 */
const UsersConstants = require('../services/users/users.constants.js');

// the agreements accepted in their current versions (a user that can use its account)
const AcceptedAgreements = Object.fromEntries(
  Object.entries(UsersConstants.Agreements).map(([name, agreement]) => [
    name,
    { version: agreement.version, date: agreement.date, acceptedAt: '2026-11-25T00:00:00.000Z' },
  ])
);

const Public = {
  /**
   * web server
   */
  Port: 8090,
  WebServer: 'http://localhost:8090',
  WebServer1: 'http://localhost:8091',

  Auth: {
    AuthProviderType: 'local', // # for testing default is local (local / firebase)
    // test values only; the salt is the example one because the password hashes of the test users are made with it
    // (the example values are refused in production, the tests run in debug mode)
    Salt: 'bcccbcccbcccbcccbcccbcccbcccbcccbcccbcccbcccbcccbcccbcccbcccbccc', // 64 chars
    S2SPass: '9d4b7e1a3c6f0825b9e2d7a4c1f6083e', // 32 characters
    PrevAuthPass: '2a7c5e9f1b3d6084c2e8a5f1d7b3096e', // 32 characters
    AuthPass: '5e8b2d6a0c4f9173e6b1a8d3f5c0927b', // 32 characters
    SmtpConfig: '{ "host": "host", "port": "465", "user": "user", "password": "password", "from": "small@localhost" }', // { host, port, user, pass, from }
  },

  AcceptedAgreements,

  // the operator named in the legal documents (SMALL_API_LEGAL_CONFIG)
  LegalConfig:
    '{ "name": "Test Operator", "address": "Test Street 1", "email": "legal@test.test", "country": "Romania" }',

  Database: {
    // the unit tests never connect (the connection is a stub): a test address, never the database of the shell; the
    // functional tests (npm run testdb, IS_TEST_DB) use the database of SMALL_API_DATABASE_URL
    // (mongodb://${MONGODB_ROOT_USERNAME}:${MONGODB_ROOT_PASSWORD}@localhost/)
    Url: process.env.IS_TEST_DB ? `${process.env.SMALL_API_DATABASE_URL}` : 'mongodb://database.testdomain.test:27017/',
    Db: 'Small-Test',
  },

  PortalSchoolID: '00000000-0000-4000-8000-000000000001',

  /**
   * schools
   */
  Schools: [
    {
      id: 'school-univ1',
      name: 'GitHub University',
      type: 'school',
      status: 'active',
      description: 'GitHub University. The place to code.',
      _lang_en: {
        status: 'Active',
      },
    },
    {
      id: 'school-high2',
      name: 'Local Highschool',
      type: 'school',
      status: 'active',
      description: '',
      _lang_en: {
        status: 'Active',
      },
    },
  ],

  SchoolsNotifications: [
    {
      serviceName: 'schools',
      modified: [
        {
          id: 'school-univ1',
          name: 'GitHub University',
          type: 'school',
          status: 'active',
        },
      ],
    },
  ],

  /**
   * users
   */
  UsersAuth: [
    {
      id: 'big.ben@testdomain.test',
      password:
        '6cfd7a4136677895eebbf06adb3bfe6a6ced1535ef7672132ae2ef3bbdee7659e72594265500ffe03d4ba937599843e4c606c2cbcb06397f20d61b1b9b158c4c',
      salt: 'salt1',
      userID: 'user1',
      type: 'user-auth',
      _test_data: {
        origPassword: 'password1',
      },
    },
    {
      id: 'john.bravo@testdomain.test',
      password:
        'c450880e016094695a54ec38fcf79f98bde8a1760bb575c328204e86219eb419cfe72e651037a1f12252230f8f2e8930a75b87ba095c1522d76d29b498f3562e',
      salt: 'salt2',
      userID: 'user2',
      type: 'user-auth',
      _test_data: {
        origPassword: 'password2',
      },
    },
  ],

  UsersSignup: [
    {
      email: 'big.ben1@testdomain.test',
      school: {
        name: 'GitHub University',
        description: 'GitHub University. The place to code.',
      },
    },
  ],

  UsersInvite: [
    {
      email: 'big.ben1@testdomain.test',
      school: {
        role: 'admin',
      },
    },
  ],

  UsersToken: [
    {
      token: 'token1',
    },
  ],

  Users: [
    {
      id: 'user1',
      email: 'big.ben@testdomain.test',
      name: 'Big Ben',
      type: 'user',
      status: 'active',
      birthday: '1980-01-01T00:00:00Z',
      phoneNumber: '+0',
      address: 'London',
      schools: [
        {
          id: 'school-univ1',
          roles: ['student'],
        },
        {
          id: 'school-high2',
          roles: ['professor', 'admin'],
        },
      ],
      _lang_en: {
        status: 'Active',
      },
    },
    {
      id: 'user2',
      email: 'john.bravo@testdomain.test',
      name: 'John Bravo',
      type: 'user',
      status: 'active',
      birthday: '2000-01-01T00:00:00Z',
      phoneNumber: '+0',
      address: 'Home alone',
      schools: [
        {
          id: 'school-univ1',
          roles: ['professor'],
        },
      ],
      _lang_en: {
        status: 'Active',
      },
    },
  ],

  UsersNotifications: [
    {
      serviceName: 'users',
      modified: [
        {
          id: 'user1',
          name: 'Big Ben',
          type: 'user',
          status: 'active',
          email: 'big.ben@testdomain.test',
          schools: [
            {
              id: 'school-univ1',
              roles: ['student'],
            },
            {
              id: 'school-high2',
              roles: ['professor', 'admin'],
            },
          ],
        },
      ],
    },
  ],

  /**
   * events
   */
  Events: [
    {
      id: 'event1',
      severity: 'info',
      messageID: 'schools.post',
      name: 'schools.post',
      target: {
        id: 'school-univ1',
        name: 'GitHub University',
        type: 'school',
      },
      args: [],
      user: {
        id: 'user1',
        username: 'big.ben@testdomain.test',
      },
      type: 'event',
      createdTimestamp: '2023-08-04T12:12:12.001Z',
      _lang_en: {
        severity: 'Info',
        message: "School 'GitHub University' added",
      },
    },
    {
      id: 'event2',
      severity: 'info',
      messageID: 'users.post',
      name: 'users.post',
      target: {
        id: 'user2',
        name: 'John Bravo',
        type: 'user',
      },
      args: [],
      user: {
        id: 'user1',
        username: 'big.ben@testdomain.test',
      },
      type: 'event',
      createdTimestamp: '2023-08-04T12:12:12.001Z',
      _lang_en: {
        severity: 'Info',
        message: "User 'John Bravo' added",
      },
    },
  ],

  EventsNotifications: [
    {
      serviceName: 'events',
      modified: [
        {
          id: 'event1',
          severity: 'info',
          messageID: 'schools.post',
          name: 'schools.post',
          target: {
            id: 'school-univ1',
            name: 'GitHub University',
            type: 'school',
          },
          args: [],
          user: {
            id: 'user1',
            username: 'Big Ben',
          },
          type: 'event',
        },
      ],
    },
  ],

  /**
   * Admins
   */
  Admins: [
    {
      id: 'user1',
      user: {
        id: 'user1',
        name: 'Big Ben',
        type: 'user',
        status: 'active',
        email: 'big.ben@testdomain.test',
      },
      type: 'admin',
    },
  ],

  AdminsNotifications: [
    {
      serviceName: 'admins',
      modified: [
        {
          id: 'user1',
          user: {
            id: 'user1',
            name: 'Big Ben',
            type: 'user',
            status: 'active',
            email: 'big.ben@testdomain.test',
          },
          name: 'Big Ben',
          type: 'admin',
          status: 'active',
        },
      ],
    },
  ],
  /**
   * students
   */
  Students: [
    {
      id: 'user1',
      user: {
        id: 'user1',
        name: 'Big Ben',
        type: 'user',
        status: 'active',
        email: 'big.ben@testdomain.test',
      },
      type: 'student',
      classes: [
        {
          id: 'class1',
          name: 'Mathematics',
          type: 'class',
          status: 'active',
          description: 'Mathematics basics',
          credits: 5,
          required: 'required',
        },
      ],
      groups: [
        {
          id: 'group1',
          name: 'Group 1A',
          type: 'group',
          status: 'active',
        },
      ],
      schedules: [
        {
          id: 'schedule1',
          name: 'Schedule Mathematics 1A',
          type: 'schedule',
          status: 'active',
          class: {
            id: 'class1',
            name: 'Mathematics',
            type: 'class',
            status: 'active',
            description: 'Mathematics basics',
            credits: 5,
            required: 'required',
          },
        },
      ],
    },
  ],

  StudentsNotifications: [
    {
      serviceName: 'students',
      modified: [
        {
          id: 'user1',
          user: {
            id: 'user1',
            name: 'Big Ben',
            type: 'user',
            status: 'active',
            email: 'big.ben@testdomain.test',
          },
          name: 'Big Ben',
          type: 'student',
          status: 'active',
        },
      ],
    },
  ],

  /**
   * Professors
   */
  Professors: [
    {
      id: 'user2',
      user: {
        id: 'user2',
        name: 'John Bravo',
        type: 'user',
        status: 'active',
        email: 'john.bravo@testdomain.test',
      },
      type: 'professor',
      classes: [
        {
          id: 'class1',
          name: 'Mathematics',
          type: 'class',
          status: 'active',
          description: 'Mathematics basics',
          credits: 5,
          required: 'required',
        },
      ],
      schedules: [
        {
          id: 'schedule1',
          name: 'Schedule Mathematics 1A',
          type: 'schedule',
          status: 'active',
          class: {
            id: 'class1',
            name: 'Mathematics',
            type: 'class',
            status: 'active',
            description: 'Mathematics basics',
            credits: 5,
            required: 'required',
          },
        },
      ],
    },
  ],

  ProfessorsNotifications: [
    {
      serviceName: 'professors',
      modified: [
        {
          id: 'user1',
          user: {
            id: 'user1',
            name: 'Big Ben',
            type: 'user',
            status: 'active',
            email: 'big.ben@testdomain.test',
          },
          type: 'professor',
          name: 'Big Ben',
          status: 'active',
        },
      ],
    },
  ],

  /**
   * Classes
   */
  Classes: [
    {
      id: 'class1',
      name: 'Mathematics',
      type: 'class',
      status: 'active',
      description: 'Mathematics basics',
      credits: 5,
      required: 'required',
      _lang_en: {
        status: 'Active',
        credits: '5',
        required: 'Required',
      },
    },
    {
      id: 'class2',
      name: 'Politics',
      type: 'class',
      status: 'active',
      description: 'Politics basics',
      credits: 3,
      required: 'optional',
      _lang_en: {
        status: 'Active',
        credits: '3',
        required: 'Optional',
      },
    },
  ],

  ClassesNotifications: [
    {
      serviceName: 'classes',
      modified: [
        {
          id: 'class1',
          name: 'Mathematics',
          type: 'class',
          status: 'active',
          description: 'Mathematics basics',
          credits: 5,
          required: 'required',
        },
      ],
    },
  ],

  /**
   * Locations
   */
  Locations: [
    {
      id: 'location1',
      name: 'Main Conference Room',
      type: 'location',
      status: 'active',
      address: 'Main Building, Main Conference Room',
      _lang_en: {
        status: 'Active',
      },
    },
    {
      id: 'location2',
      name: 'Second Room',
      type: 'location',
      status: 'active',
      address: 'Main Building, 1st floor, second room',
      _lang_en: {
        status: 'Active',
      },
    },
  ],

  LocationsNotifications: [
    {
      serviceName: 'locations',
      modified: [
        {
          id: 'location1',
          name: 'Main Conference Room',
          type: 'location',
          status: 'active',
          address: 'Main Building, Main Conference Room',
        },
      ],
    },
  ],

  /**
   * Groups
   */
  Groups: [
    {
      id: 'group1',
      name: 'Group 1A',
      type: 'group',
      status: 'active',
      description: 'Group 1A. First year',
      students: [
        {
          id: 'user1',
          user: {
            id: 'user1',
            name: 'Big Ben',
            type: 'user',
            status: 'active',
            email: 'big.ben@testdomain.test',
          },
          type: 'student',
        },
      ],
      schedules: [
        {
          id: 'schedule1',
          name: 'Schedule Mathematics 1A',
          type: 'schedule',
          status: 'active',
          class: {
            id: 'class1',
            name: 'Mathematics',
            type: 'class',
            status: 'active',
            description: 'Mathematics basics',
            credits: 5,
            required: 'required',
          },
        },
      ],
      _lang_en: {
        status: 'Active',
      },
    },
  ],

  GroupsNotifications: [
    {
      serviceName: 'groups',
      modified: [
        {
          id: 'group1',
          name: 'Group1A',
          type: 'group',
          status: 'active',
          students: [
            {
              id: 'user1',
              name: 'Big Ben',
              type: 'student',
              status: 'active',
            },
          ],
        },
      ],
    },
  ],

  /**
   * Schedules
   */
  Schedules: [
    {
      id: 'schedule1',
      name: 'Schedule Mathematics 1A',
      type: 'schedule',
      status: 'active',
      class: {
        id: 'class1',
        name: 'Mathematics',
        type: 'class',
        status: 'active',
        description: 'Mathematics basics',
        credits: 5,
        required: 'required',
      },
      schedules: [
        {
          id: 'inner1',
          timestamp: '2023-12-04T08:00:00.000Z', // every Monday at 08:00
          frequency: 'weekly',
          status: 'active',
          location: {
            id: 'location1',
            name: 'Main Conference Room',
            type: 'location',
            status: 'active',
            address: 'Main Building, Main Conference Room',
          },
        },
      ],
      professors: [
        {
          id: 'user2',
          user: {
            id: 'user2',
            name: 'John Bravo',
            type: 'user',
            status: 'active',
            email: 'john.bravo@testdomain.test',
          },
          type: 'professor',
        },
      ],
      groups: [
        {
          id: 'group1',
          name: 'Group 1A',
          type: 'group',
          status: 'active',
          description: 'Group 1A. First year',
        },
      ],
      students: [
        {
          id: 'user1',
          user: {
            id: 'user1',
            name: 'Big Ben',
            type: 'user',
            status: 'active',
            email: 'big.ben@testdomain.test',
          },
          type: 'student',
        },
      ],
      _lang_en: {
        status: 'Active',
      },
    },
  ],

  SchedulesNotifications: [
    {
      serviceName: 'schedules',
      modified: [
        {
          id: 'schedule1',
          name: 'schedule1A',
          type: 'schedule',
          status: 'active',
          students: [
            {
              id: 'user1',
              name: 'Big Ben',
              type: 'student',
              status: 'active',
            },
          ],
        },
      ],
    },
  ],
};

module.exports = { ...Public };
