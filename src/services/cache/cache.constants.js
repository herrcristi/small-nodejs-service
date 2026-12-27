/**
 * Constants file
 */
const Public = {
  // the collections whose objects are cached, by the service that reads them: the session (users-auth) and the user
  // (users) of a request, the two objects that almost every request asks for
  // never here: the passwords (the collection users-auth), which are always read in the database, and the objects of the
  // schools, whose lists are read in the database anyway
  Collections: { 'users-auth': 'users-auth-sessions', users: 'users' },

  // the fields of a changed object that the cache takes: its id and its version (when it was created, its number of
  // changes)
  NotificationProjection: { id: 1, createdTimestamp: 1, modifiedCount: 1 },

  // the number of changes of an object that was removed: larger than the one of every version read before, so none of
  // them is cached again
  RemovedCount: Number.MAX_SAFE_INTEGER,

  // the objects changed a short time ago: how long they are remembered (in seconds: longer than a read can take, and
  // than a secondary is late), and the memory for them (in bytes: about 70000 objects)
  ChangedExpiresIn: 2 * 60,
  ChangedSize: 16 * 1024 * 1024,
};

module.exports = { ...Public };
