/**
 * Upgrade of an existing database: a schedule does not have the students of its groups anymore, each student has the
 * schedules of its groups inside these groups
 *
 * run it once, while the services are stopped, before the start of the new version
 *   mongosh "<url>" --file tools/database/schedules-without-groups-students.js
 *   <url>: the one of the database, with its name (SMALL_API_DATABASE_DB)
 *   example: mongodb://<user>:<password>@localhost:27017/<name>?authSource=admin
 * then start the services, and "Resync all schools" as a portal admin (the Jobs page): it puts the schedules in the
 * students
 * (it can be run again: it changes nothing else)
 *
 * without it the services work, but the schedules keep the old lists of students (with their emails), and the students
 * see the schedules of their groups in them only after these groups change
 */
const collectionsNames = db.getCollectionNames().sort();

// 1. the schedules of each school: remove the students of their groups, and their index
// example: groups: [{ id: 'chess', name: 'Chess', students: [...] }] => groups: [{ id: 'chess', name: 'Chess' }]
const schedulesNames = collectionsNames.filter((name) => name.startsWith('schedules_'));
for (const name of schedulesNames) {
  const collection = db.getCollection(name);
  const filter = { 'groups.students': { $exists: true } };
  const r = collection.updateMany(filter, { $unset: { 'groups.$[].students': '' } });

  const oldIndex = collection.getIndexes().find(({ key }) => key['groups.students.id']);
  if (oldIndex) {
    collection.dropIndex(oldIndex.name);
  }

  print(`${name}: ${r.modifiedCount} schedules were changed, ${oldIndex ? 'the index was removed' : 'no old index'}`);
}

// 2. the groups of each school get a new version: a resync updates only the older groups of the students, now all are
// older
const groupsNames = collectionsNames.filter((name) => name.startsWith('groups_'));
for (const name of groupsNames) {
  const r = db.getCollection(name).updateMany({}, { $inc: { modifiedCount: 1 } });
  print(`${name}: ${r.modifiedCount} groups have a new version`);
}
