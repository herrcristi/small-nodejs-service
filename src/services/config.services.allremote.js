/**
 * Services config: each service in its own process, they call each other over REST (npm run allremote)
 *
 * each process is on its own port (SMALL_API_PROCESSES_PORT, then the next ones), and a gateway on the port of the api
 * (SMALL_API_PORT) sends each request to the process of its service
 * the processes are in the order of their setup: the setup of a service may need the one of a service before it (the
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
   * the processes: one for each service, named after it
   * [{ name: 'schools', services: [SchoolsConfig] }, { name: 'users-auth', services: [UsersAuthConfig] }, ...]
   */
  Processes: [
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
  ].map((service) => ({ name: service.ServiceName, services: [service] })),
};

module.exports = { ...Public };
