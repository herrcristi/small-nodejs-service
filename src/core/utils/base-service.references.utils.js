/**
 * Base service - references
 */

const CommonUtils = require('./common.utils.js');
const DbOpsUtils = require('./db-ops.utils.js');
const TranslationsUtils = require('./translations.utils.js');

const Utils = {
  /**
   * convert fieldName to object
   * there are 4 situations:
   *    string, object.id,                    -> object.id
   *    array of strings, array of object.id  -> [ object.id, ... ]
   *
   */
  convertToObject: (obj, fieldsPath, index /*use index to avoid slice*/) => {
    const fieldName = fieldsPath[index];
    const field = obj[fieldName];
    if (!field) {
      return;
    }

    if (index === fieldsPath.length - 1) {
      // last field is the field to be converted
      if (Array.isArray(field)) {
        for (const i in field) {
          if (typeof field[i] === 'string') {
            // assume string is the id
            field[i] = { id: field[i] };
          }
        }
      } else if (typeof field === 'string') {
        // assume string is the id
        obj[fieldName] = { id: field };
      }
    } else {
      // intermediate fields
      if (Array.isArray(field)) {
        for (const i in field) {
          Utils.convertToObject(field[i], fieldsPath, index + 1);
        }
      } else if (typeof field === 'object') {
        Utils.convertToObject(field, fieldsPath, index + 1);
      }
    }
  },

  /**
   * get ids from fieldName
   */
  collectIDs: (targetsMap, obj, fieldsPath, index /*use index to avoid slice*/) => {
    const fieldName = fieldsPath[index];
    const field = obj[fieldName];
    if (!field) {
      return;
    }

    if (index === fieldsPath.length - 1) {
      // last field is the populate field
      const vals = Array.isArray(field) ? field : [field];
      for (const o of vals) {
        if (o?.id) {
          targetsMap[o.id] = 1;
        }
      }
    } else {
      // intermediate fields
      if (Array.isArray(field)) {
        for (const i in field) {
          Utils.collectIDs(targetsMap, field[i], fieldsPath, index + 1);
        }
      } else if (typeof field === 'object') {
        Utils.collectIDs(targetsMap, field, fieldsPath, index + 1);
      }
    }
  },

  /**
   * populate: the references found get the info of their objects; in a list the ones not found are left out (a group
   * with a valid and an unknown student keeps the valid one), a single reference not found is added to missingIDs (a
   * schedule can not be without its class: the caller refuses the write), e.g.
   *   students: [{ id: 'S1' }, { id: 'NO-SUCH' }] -> students: [{ id: 'S1', name: ... }]
   *   class: { id: 'NO-SUCH' } -> missingIDs ['NO-SUCH']
   */
  populate: (targetsMap, obj, fieldsPath, index /*use index to avoid slice*/, missingIDs) => {
    const fieldName = fieldsPath[index];
    const field = obj[fieldName];
    if (!field) {
      return;
    }

    if (index === fieldsPath.length - 1) {
      // last field is the populate field
      const isArray = Array.isArray(field);
      const vals = isArray ? field : [field];
      let newVals = [];
      for (const o of vals) {
        if (o?.id) {
          const details = targetsMap[o.id];
          if (details) {
            Object.assign(o, details);
            newVals.push(o); // keep only found ones
          } else if (!isArray) {
            missingIDs.push(o.id);
          }
        }
      }

      obj[fieldName] = isArray ? newVals : newVals.length ? newVals[0] : null;
    } else {
      // intermediate fields
      if (Array.isArray(field)) {
        for (const i in field) {
          Utils.populate(targetsMap, field[i], fieldsPath, index + 1, missingIDs);
        }
      } else if (typeof field === 'object') {
        Utils.populate(targetsMap, field, fieldsPath, index + 1, missingIDs);
      }
    }
  },

  /**
   * a single reference not found (409: it was deleted in the meantime, or it never existed), e.g.
   *   'schedules[].location', ['L1'] -> 'The referenced location was not found, it may have been deleted: L1'
   */
  errorMissing: (fieldName, missingIDs) => {
    const name = fieldName.split('.').pop();
    const msg = `The referenced ${name} was not found, it may have been deleted: ${missingIDs.join(', ')}`;
    return { status: 409, error: { message: msg, error: new Error(msg) } };
  },
};

const Public = {
  /**
   * get the ids of the references of some objects, each id once
   * objs: the objects, fieldName: the field of the reference (user, groups[], schedules[].location)
   * returns [ids]
   * example: the groups of two students
   *   objs:    [{ id: 'jane', groups: [{ id: 'A' }, { id: 'B' }] }, { id: 'john', groups: [{ id: 'A' }] }]
   *   returns: ['A', 'B']
   */
  getReferencesIDs: (objs, fieldName) => {
    const fieldsPath = fieldName.replaceAll('[]', '').split('.');
    const targetsMap = {};
    for (const obj of objs) {
      Utils.collectIDs(targetsMap, obj, fieldsPath, 0);
    }

    return Object.keys(targetsMap);
  },

  /**
   * split some referenced objects into chunks, by the count of the objects that should have a reference to them: a
   * chunk is updated in one database call (DbOpsUtils.putManyReferences), which has 30 s at most
   * referencedObjs: [{ objInfo, targetsIDs: [ids] }]
   * maxTargets: how many targetsIDs a chunk has at most; an object with more of them is alone in its chunk
   * returns [[{ objInfo, targetsIDs }]]
   * example: 1000 students at most, the groups A (600 students), B (400 students) and C (30 students)
   *   returns: [[A, B], [C]]
   */
  getChunksByTargets: (referencedObjs, maxTargets) => {
    const chunks = [];
    let targetsCount = 0; // of the last chunk
    for (const referencedObj of referencedObjs) {
      const count = referencedObj.targetsIDs.length;
      if (!chunks.length || targetsCount + count > maxTargets) {
        chunks.push([referencedObj]);
        targetsCount = count;
        continue;
      }

      chunks.at(-1).push(referencedObj);
      targetsCount += count;
    }

    return chunks;
  },

  /**
   * populate the field by getting the detail info via rest
   * config: { fieldName, service, projection, translations? } (translations: the translated fields of the referenced
   *   object, see TranslationsUtils.addReferenceTranslations)
   * writtenTarget: the target of this reference written by the same request, as its write answered it (passed by the
   * caller that has it, never from a request): the reference to it is filled from it, it is not read again (a
   * secondary may not have it yet); the other targets are read
   */
  populate: async (configRef, objs, _ctx, writtenTarget) => {
    const fieldsPath = configRef.fieldName.replaceAll('[]', '').split('.');
    // convert to object first
    for (const i in objs) {
      Utils.convertToObject(objs[i], fieldsPath, 0);
    }

    // get all ids first
    const targetsIDs = Public.getReferencesIDs(objs, configRef.fieldName);

    const targetsMap = {};
    if (!targetsIDs.length) {
      console.log(`\nSkipping calling targets to populate info for field '${configRef.fieldName}'`);
    } else {
      const projection = configRef.projection || {
        id: 1,
        name: 1,
        type: 1,
        status: 1,
        createdTimestamp: 1,
        modifiedCount: 1,
      };

      // the target written by the same request: the answer of its write
      const writtenID = writtenTarget?.id;
      if (targetsIDs.includes(writtenID)) {
        targetsMap[writtenID] = CommonUtils.getProjectedObj(writtenTarget, projection);
      }

      // get the other targets, on the primary: a target written just before (by an earlier request, or by another
      // service in the same request: the school of a signup) is found, a reference to it would be dropped
      const readIDs = targetsIDs.filter((id) => id !== writtenID);
      if (readIDs.length) {
        const options = { readPreference: DbOpsUtils.Constants.ReadPrimary };
        let rs = await configRef.service.getAllByIDs(readIDs, { ...projection, _id: 0 }, _ctx, options);
        if (rs.error) {
          return rs;
        }

        if (readIDs.length != rs.value.length) {
          console.log(`\nNot all targets were found for field '${configRef.fieldName}'`);
        }

        for (const obj of rs.value) {
          targetsMap[obj.id] = obj;
        }
      }
    }

    // update info, with the translations of the referenced object (configRef.translations: _lang_en.user.status)
    const missingIDs = [];
    for (let i in objs) {
      Utils.populate(targetsMap, objs[i], fieldsPath, 0, missingIDs);
      TranslationsUtils.addReferenceTranslations(objs[i], configRef, objs[i][configRef.fieldName], _ctx);
    }

    // a single reference not found: the write is refused (a schedule without its class, or a location of its
    // schedules that is gone, would be stored with null), a list keeps the ones found
    if (missingIDs.length) {
      return Utils.errorMissing(configRef.fieldName, missingIDs);
    }

    console.log(`\nTargets expanded for field '${configRef.fieldName}'`);

    return { status: 200, value: objs };
  },

  /**
   * populate references
   * config: { ..., fillReferences, references: [ { fieldName, service, projection, translations? } ] }
   * writtenTargets: { [fieldName]: target } the targets written by the same request, by the reference that points to
   * them (see populate)
   */
  populateReferences: async (config, obj_objs, _ctx, writtenTargets) => {
    if (!config.fillReferences || !Array.isArray(config.references)) {
      return { status: 200, value: null }; // skipped
    }

    let objs = Array.isArray(obj_objs) ? obj_objs : [obj_objs];
    objs = objs.filter((item) => item != null);
    if (!objs.length) {
      return { status: 200, value: null }; // skipped
    }

    for (const configRef of config.references) {
      const writtenTarget = writtenTargets?.[configRef.fieldName];
      let r = await Public.populate(configRef, objs, _ctx, writtenTarget);
      if (r.error) {
        console.log(
          `\n${config.serviceName}: Failed to populate references for: ${JSON.stringify(
            objs.map((item) => CommonUtils.protectData(item)),
            CommonUtils.stringifyList,
            2
          )}. Error: ${JSON.stringify(r.error, null, 2)}`
        );
        return r;
      }
    }

    return { status: 200, value: true }; // success
  },
};

module.exports = { ...Public };
