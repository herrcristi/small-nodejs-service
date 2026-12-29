/**
 * Services config: all the services in one process, they call each other directly (npm start, npm run alllocal)
 *
 * the process is on the port of the api (SMALL_API_PORT), there is no gateway
 * the services are in the order of their start: the setup of a service may need the one of a service before it (the
 * first portal admin needs the portal school)
 */
const SchoolsConfig = require('./schools/schools.config.js');
const UsersAuthConfig = require('./users-auth/users-auth.config.js');
const UsersConfig = require('./users/users.config.js');
const EventsConfig = require('./events/events.config.js');
const AdminsConfig = require('./admins/admins.config.js');
const StudentsConfig = require('./students/students.config.js');
const ProfessorsConfig = require('./professors/professors.config.js');
const ClassesConfig = require('./classes/classes.config.js');
const LocationsConfig = require('./locations/locations.config.js');
const GroupsConfig = require('./groups/groups.config.js');
const SchedulesConfig = require('./schedules/schedules.config.js');
const JobsConfig = require('./jobs/jobs.config.js');
const ResyncConfig = require('./resync/resync.config.js');

const Public = {
  /**
   * the processes: [{ name, services }]
   */
  Processes: [
    {
      name: 'all',
      services: [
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
      ],
    },
  ],
};

module.exports = { ...Public };
