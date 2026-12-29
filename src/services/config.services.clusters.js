/**
 * Services config: the services grouped in a few processes (clusters), the services of a cluster call each other
 * directly, the others over REST (npm run clusters)
 *
 * each cluster is on its own port (SMALL_API_PROCESSES_PORT, then the next ones), and a gateway on the port of the api
 * (SMALL_API_PORT) sends each request to the cluster of its service
 * the clusters are in the order of their setup: the setup of a service may need the one of a service before it (the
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
      // the schools, the users, their login and their roles in the schools: every request is checked by users-auth,
      // a login reads the user, its schools and its roles, and a change of a user is sent to its roles (admins,
      // students, professors) and to users-auth; together, all of these are direct calls
      name: 'accounts',
      services: [SchoolsConfig, UsersAuthConfig, UsersConfig, AdminsConfig, StudentsConfig, ProfessorsConfig],
    },
    {
      // the events and the jobs: the other services write them (what was done, the progress of a long work), so many
      // writes do not slow down the other services; the resync works in the background, and writes jobs
      name: 'events',
      services: [EventsConfig, JobsConfig, ResyncConfig],
    },
    {
      // the classes and the locations of a school: changed rarely, read by the others
      name: 'classes-locations',
      services: [ClassesConfig, LocationsConfig],
    },
    {
      // the groups and the schedules: each one is notified of the changes of the other one
      name: 'groups-schedules',
      services: [GroupsConfig, SchedulesConfig],
    },
  ],
};

module.exports = { ...Public };
