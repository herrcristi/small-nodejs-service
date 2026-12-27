/**
 * Constants file
 */
const Public = {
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

  // the objects changed a short time ago: how long they are remembered (in seconds: longer than a read can take, and
  // than a secondary is late), and the memory for them (in bytes: about 70000 objects)
  ChangedExpiresIn: 2 * 60,
  ChangedSize: 16 * 1024 * 1024,
};

module.exports = { ...Public };
