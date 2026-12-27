/**
 * Constants file
 */
const WebConstants = require('../../web-server/web-server.constants.js');

const Public = {
  // paths: only internal ones, the cache is called by the services
  ApiPathInternal: `${WebConstants.BaseApiPathInternal}/cache`,

  // service name
  ServiceName: 'cache',
  ServiceNameInternal: 'cache-internal',

  // the services whose objects are cached, by the place of their objects: one collection for all the schools (users), or
  // one for each school (students_<school id>)
  // never here: the sessions and the passwords (users-auth), which are always read in the database, and the events,
  // which are written by every change and almost never read by their id
  GlobalServices: ['schools', 'users'],
  SchoolServices: ['admins', 'students', 'professors', 'classes', 'locations', 'groups', 'schedules'],

  // the fields of a notified object that the cache takes: its id, its version (when it was created, its number of
  // changes), and its previous id when it got another one
  NotificationProjection: { id: 1, createdTimestamp: 1, modifiedCount: 1, previousID: 1 },

  // the number of changes of an object that was removed: larger than the one of every version read before, so none of
  // them is cached again
  RemovedCount: Number.MAX_SAFE_INTEGER,

  // the removed objects known only by the id of the database (the change stream gives nothing else): how long they are
  // remembered (in seconds: longer than a read can take), and the memory for them (in bytes)
  RemovedExpiresIn: 2 * 60,
  RemovedSize: 4 * 1024 * 1024,

  // a call to the cache from another process: how long it is waited for, and how long the cache is not asked after a
  // call that failed (in ms); meanwhile the objects are read in the database
  CallTimeout: 1000,
  PauseAfterFailure: 5 * 1000,

  // how many objects are given to the cache in one call
  ChunkSize: 100,
};

module.exports = { ...Public };
