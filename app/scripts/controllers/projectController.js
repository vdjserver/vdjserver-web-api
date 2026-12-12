
'use strict';

//
// projectController.js
// Handle project entry points
//
// VDJServer Analysis Portal
// VDJ API Service
// https://vdjserver.org
//
// Copyright (C) 2020 The University of Texas Southwestern Medical Center
//
// Author: Scott Christley <scott.christley@utsouthwestern.edu>
//
// This program is free software: you can redistribute it and/or modify
// it under the terms of the GNU Affero General Public License as published
// by the Free Software Foundation, either version 3 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU Affero General Public License for more details.
//
// You should have received a copy of the GNU Affero General Public License
// along with this program.  If not, see <https://www.gnu.org/licenses/>.
//

var ProjectController = {};
module.exports = ProjectController;

// App
var app = require('../app');
var config = require('../config/config');

// Tapis
var tapisSettings = require('vdj-tapis-js/tapisSettings');
var tapisIO = tapisSettings.get_default_tapis();
var ServiceAccount = tapisIO.serviceAccount;
var GuestAccount = tapisIO.guestAccount;
var webhookIO = require('vdj-tapis-js/webhookIO');
var authController = tapisIO.authController;

// Controllers
var apiResponseController = require('./apiResponseController');

// Models
var FileUploadJob = require('../models/fileUploadJob');
var AnalysisDocument = require('../models/AnalysisDocument');

var airr = require('airr-js');
var vdj_schema = require('vdjserver-schema');

// Queues
var filePermissionsQueueManager = require('../queues/filePermissionsQueueManager');
var projectQueueManager = require('../queues/projectQueueManager');
var jobQueueManager = require('../queues/jobQueueManager');

// Node Libraries
var yaml = require('js-yaml');
var d3 = require('d3');
const { v4: uuidv4 } = require('uuid');
var moment = require('moment');

//
// Creates a project and all initial directories
//
ProjectController.createProject = function(request, response) {
    const context = 'ProjectController.createProject';

    var project = request.body.project;
    var projectName = project['study_title'];
    var username    = request.user.username;

    var projectMetadata;
    var uuid;

    // set the username as the project owner
    //project['owner'] = username;

    config.log.info(context, 'username: ' + username + ', project name: ' + projectName);

    ServiceAccount.getToken()
        .then(function(token) {
            return tapisIO.createProjectMetadata(username, project);
        })
        .then(function(_projectMetadata) {
            // Save these for later
            projectMetadata = _projectMetadata;
            uuid = projectMetadata.uuid;

            config.log.info(context, 'created project metadata for username: ' + username + ', project name: ' + projectName + ' uuid: ' + uuid);

            // create project/files directory
            return tapisIO.createProjectDirectory(uuid + '/files');
        })
        // create project/analyses directory
        .then(function() {
            config.log.info(context, 'created files dir for username: ' + username + ', project name: ' + projectName + ' uuid: ' + uuid);

            return tapisIO.createProjectDirectory(uuid + '/analyses');
        })
        // create project/deleted directory
        .then(function() {
            config.log.info(context, 'created analyses dir for username: ' + username + ', project name: ' + projectName + ' uuid: ' + uuid);

            return tapisIO.createProjectDirectory(uuid + '/deleted');
        })
        // set permissions on project directories
        .then(function() {
            config.log.info(context, 'set file permissions for username: ' + username + ', project name: ' + projectName + ' uuid: ' + uuid);

            return tapisIO.grantProjectFilePermissions(username, uuid, '');
        })
        .then(function() {
            return tapisIO.grantProjectFilePermissions(username, uuid, 'files');
        })
        .then(function() {
            return tapisIO.grantProjectFilePermissions(username, uuid, 'analyses');
        })
        .then(function() {
            return tapisIO.grantProjectFilePermissions(username, uuid, 'deleted');
        })
        .then(function() {
            config.log.info(context, 'complete for username: ' + username + ', project name: ' + projectName + ' uuid: ' + uuid);

            // End user should only see standard Agave meta output
            apiResponseController.sendSuccess(projectMetadata, response);
        })
        .catch(function(error) {
            var msg = 'error - username ' + username + ', project name ' + projectName + ', error ' + error;
            msg = config.log.error(context, msg);
            webhookIO.postToSlack(msg);
            apiResponseController.sendError(msg, 500, response);
        });
};

//
// Project metadata operations
//
ProjectController.getProjectMetadata = async function(request, response) {
    const context = 'ProjectController.getProjectMetadata';
    var msg = null;
    var username = request['user']['username'];

    config.log.info(context, 'user: ' + username);

    // get metadata
    var metadata = await tapisIO.getProjectMetadata(username)
        .catch(function(error) {
            msg = 'got error for ' + username
                + ', error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    return apiResponseController.sendSuccess(metadata, response);
};

ProjectController.getArchivedProjectMetadata = async function(request, response) {
    const context = 'ProjectController.getArchivedProjectMetadata';
    var msg = null;
    var username = request['user']['username'];

    config.log.info(context, 'user: ' + username);

    // get metadata
    var metadata = await tapisIO.getProjectMetadata(username, null, true)
        .catch(function(error) {
            msg = 'got error for ' + username
                + ', error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    return apiResponseController.sendSuccess(metadata, response);
};

ProjectController.getPublicProjectMetadata = async function(request, response) {
    const context = 'ProjectController.getPublicProjectMetadata';
    var msg = null;
    var username = request['user']['username'];

    config.log.info(context, 'user: ' + username);

    // get metadata
    var metadata = await tapisIO.getPublicProjectMetadata(username, null, true)
        .catch(function(error) {
            msg = 'got error for ' + username
                + ', error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    return apiResponseController.sendSuccess(metadata, response);
};

ProjectController.queryMetadata = async function(request, response) {
    const context = 'ProjectController.queryMetadata';
    var project_uuid = request.params.project_uuid;
    var meta_name = request.params.name;
    var username = request['user']['username'];
    var msg = null;

    config.log.info(context, 'project: ' + project_uuid + ' with name: ' + meta_name + ' by user: ' + username);

    // get metadata
    var metadata = await tapisIO.queryMetadataForProject(project_uuid, meta_name)
        .catch(function(error) {
            msg = 'got error for project: ' + project_uuid + ' with name: ' + meta_name + ' by user: ' + username
                + ', error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    return apiResponseController.sendSuccess(metadata, response);
};

ProjectController.createMetadata = async function(request, response) {
    const context = 'ProjectController.createMetadata';
    var project_uuid = request.params.project_uuid;
    var meta_name = request.params.name;
    var obj = request.body;
    var username = request['user']['username'];
    var msg = null;

    config.log.info(context, 'project: ' + project_uuid + ' with name: ' + meta_name + ' by user: ' + username);

    // create metadata
    var metadata = await tapisIO.createMetadataForProject(project_uuid, meta_name, obj)
        .catch(function(error) {
            msg = 'got error for project: ' + project_uuid + ' with name: ' + meta_name + ' by user: ' + username
                + ', error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    return apiResponseController.sendSuccess(metadata, response);
};

ProjectController.getMetadata = async function(request, response) {
    const context = 'ProjectController.getMetadata';
    var project_uuid = request.params.project_uuid;
    var meta_uuid = request.params.uuid;
    var username = request['user']['username'];
    var msg = null;
    var metadata = null;

    config.log.info(context, 'project: ' + project_uuid + ' with uuid: ' + meta_uuid);

    // the project metadata does not have associationIds set to itself, so handle it specially
    if (project_uuid == meta_uuid) {
        metadata = await tapisIO.getProjectMetadata(username, meta_uuid)
            .catch(function(error) {
                msg = 'got error for project: ' + project_uuid + ' with uuid: ' + meta_uuid + ' by user: ' + username
                    + ', error: ' + error;
            });
        if (msg) {
            msg = config.log.error(context, msg);
            webhookIO.postToSlack(msg);
            return apiResponseController.sendError(msg, 500, response);
        }
    } else {
        metadata = await tapisIO.getMetadataForProject(project_uuid, meta_uuid)
            .catch(function(error) {
                msg = 'got error for project: ' + project_uuid + ' with uuid: ' + meta_uuid + ' by user: ' + username
                    + ', error: ' + error;
            });
        if (msg) {
            msg = config.log.error(context, msg);
            webhookIO.postToSlack(msg);
            return apiResponseController.sendError(msg, 500, response);
        }
    }

    // record with uuid not found, so return 404
    if (!metadata) return apiResponseController.sendError('Not found', 404, response);

    return apiResponseController.sendSuccess(metadata, response);
};

// security: project authorization has confirmed user has write access for project
ProjectController.updateMetadata = async function(request, response) {
    const context = 'ProjectController.updateMetadata';
    var project_uuid = request.params.project_uuid;
    var meta_uuid = request.params.uuid;
    var obj = request.body;
    var username = request['user']['username'];
    var msg = null;

    config.log.info(context, 'project: ' + project_uuid + ' with uuid: ' + meta_uuid);

    // if object uuid is provided, it must match
    if (obj['uuid'] && obj['uuid'] != meta_uuid)
        return apiResponseController.sendError('Metadata uuid: ' + meta_uuid + ' does not match object uuid: ' + obj['uuid'], 400, response);

    var metadata = await tapisIO.updateMetadataForProject(project_uuid, meta_uuid, obj)
        .catch(function(error) {
            msg = 'got error for project: ' + project_uuid + ' with uuid: ' + meta_uuid + ' by user: ' + username
                + ', error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    // record with uuid not found, so return 404
    if (!metadata) return apiResponseController.sendError('Not found', 404, response);

    return apiResponseController.sendSuccess(metadata, response);
};

ProjectController.deleteMetadata = async function(request, response) {
    const context = 'ProjectController.deleteMetadata';
    var project_uuid = request.params.project_uuid;
    var meta_uuid = request.params.uuid;
    var username = request['user']['username'];
    var msg = null;

    config.log.info(context,'project: ' + project_uuid + ' with uuid: ' + meta_uuid + ' by user: ' + username);

    if (project_uuid == meta_uuid)
        return apiResponseController.sendError('Project uuid matches metadata uuid, cannot delete project, use archive endpoint instead.', 400, response);

    var metadata = await tapisIO.getMetadataForProject(project_uuid, meta_uuid)
        .catch(function(error) {
            msg = 'got error for project: ' + project_uuid + ' with uuid: ' + meta_uuid + ' by user: ' + username
                + ', error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    // record with uuid not found, so return 404
    if (!metadata) return apiResponseController.sendError('Not found', 404, response);

    // don't use for deleting project files
    if (metadata['name'] == 'project_file')
        return apiResponseController.sendError('Cannot delete project file, use deleteProjectFileMetadata endpoint instead.', 400, response);

    var metadata = await tapisIO.deleteMetadataForProject(project_uuid, meta_uuid)
        .catch(function(error) {
            msg = 'got error for project: ' + project_uuid + ' with uuid: ' + meta_uuid + ' by user: ' + username
                + ', error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    return apiResponseController.sendSuccess('Deleted', response);
};

//
// Attach an uploaded file to the project
// security: project authorization has confirmed user has write access for project
//
ProjectController.importFile = async function(request, response) {
    const context = 'ProjectController.importFile';
    var projectUuid = request.params.project_uuid;
    var msg = null;

    config.log.info(context, 'start, project: ' + projectUuid);

    console.log(request.body);
    var fileNotification = {
        project_file: request.body,
        filePath:    request.body.path,
        projectUuid: projectUuid
    };

    // verify file notification
    var fileUploadJob = new FileUploadJob(fileNotification);
    await fileUploadJob.verifyFileNotification()
        .catch(function(error) {
            msg = 'failed verifyFileNotification: ' + JSON.stringify(fileNotification) + ', error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }
    //console.log(fileUploadJob);

    filePermissionsQueueManager.importFile(fileUploadJob);

    config.log.info(context,'queued for file uuid ' + fileUploadJob.fileUuid);
    return apiResponseController.sendSuccess('Importing file', response);
};

//
// Generate postit for project fil
// security: project authorization has confirmed user has write access for project
//
ProjectController.postitFile = async function(request, response) {
    const context = 'ProjectController.postitFile';
    var project_uuid = request.params.project_uuid;
    var obj = request.body;
    var path = request.body.path;
    var msg = null;

    config.log.info(context, 'start, project: ' + project_uuid + ' path:' + path);

    // TODO: can .. be in the path?

    // get file detail, the path should be relative to the project directory
    var detail = await tapisIO.getProjectFileDetail(project_uuid + '/' + path)
        .catch(function(error) {
            msg = 'Cannot get file detail, error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 400, response);
    }
    if (!detail) {
        return Promise.reject(new Error('Could not get file detail for path: ' + path));
    }
    if (detail.length != 1) {
        return Promise.reject(new Error('Invalid length (!= 1) for file detail query for path: ' + path));
    }
    detail = detail[0];
    if (detail.type != 'file') {
        return Promise.reject(new Error('file path: ' + path + ' is not a file.'))
    }

    // create postit
    var postit = await tapisIO.createProjectFilePostit(project_uuid, obj)
        .catch(function(error) {
            msg = 'Could not create postit, error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }
    //console.log(postit);

    config.log.info(context,'created postit: ' + postit['result']['id'] + ' url: ' + postit['result']['redeemUrl']);

    return apiResponseController.sendSuccess(postit['result'], response);
};

// get project file metadata by file name
// security: project authorization has confirmed user has write access for project
ProjectController.getProjectFileMetadata = async function(request, response) {
    const context = 'ProjectController.getProjectFileMetadata';
    var project_uuid = request.params.project_uuid;
    var filename = decodeURIComponent(request.params.name);
    var username = request['user']['username'];
    var msg = null;

    var filter = { "value.name": filename };
    var metadata = await tapisIO.queryMetadataForProject(project_uuid, 'project_file', filter)
        .catch(function(error) {
            msg = 'got error for project: ' + project_uuid + ' filename: ' + filename + ' by user: ' + username
                + ', error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    // record with uuid not found, so return 404
    if (!metadata) return apiResponseController.sendError('Not found', 404, response);

    return apiResponseController.sendSuccess(metadata, response);
};

// delete project file and metadata by file name
// security: project authorization has confirmed user has write access for project
ProjectController.deleteProjectFileMetadata = async function(request, response) {
    const context = 'ProjectController.deleteProjectFileMetadata';
    var project_uuid = request.params.project_uuid;
    var filename = decodeURIComponent(request.params.name);
    var username = request['user']['username'];
    var msg = null;

    config.log.info(context, 'start, project: ' + project_uuid + ' filename: ' + filename + ' by user: ' + username);

    // we do a soft delete by moving the file and changing metadata name
    // rough provenance for jobs and such that might reference the file

    // first get the metadata entry
    var filter = { "value.name": filename };
    var metadata = await tapisIO.queryMetadataForProject(project_uuid, 'project_file', filter)
        .catch(function(error) {
            msg = 'tapisIO.queryMetadataForProject error for project: ' + project_uuid + ' filename: ' + filename + ' by user: ' + username
                + ', error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    // this shouldn't happen
    if (!metadata) return Promise.reject(new Error('empty query response.'));
    // 404 not found
    if (metadata.length == 0) return apiResponseController.sendError('Not found', 404, response);
    // yikes!
    if (metadata.length != 1) return Promise.reject(new Error('internal error, multiple records have the same filename.'));
    // eliminate array
    metadata = metadata[0];

    // a time-based directory allows for soft deletion of files with the same name
    var fromPath = metadata['value']['path'];
    var datetimeDir = moment().format('YYYY-MM-DD-HH-mm-ss-SS');
    var moveDir = project_uuid + '/deleted/' + datetimeDir;
    await tapisIO.createProjectDirectory(moveDir)
        .catch(function(error) {
            msg = 'tapisIO.createProjectDirectory error for project: ' + project_uuid + ' filename: ' + filename + ' by user: ' + username
                + ', error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    // update the metadata entry
    metadata['name'] = 'deleted_file';
    metadata['value']['path'] = '/projects/' + moveDir + '/' + metadata['value']['name'];
    metadata['value']['url'] = 'tapis://' + tapisSettings.storageSystem + metadata['value']['path'];
    await tapisIO.updateMetadataForProject(project_uuid, metadata['uuid'], metadata)
        .catch(function(error) {
            msg = 'tapisIO.updateMetadata error for project: ' + project_uuid + ' filename: ' + filename + ' by user: ' + username
                + ', error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    // move the file
    await tapisIO.moveProjectFile(fromPath, metadata['value']['path'])
        .catch(function(error) {
            msg = 'tapisIO.moveProjectFile error for project: ' + project_uuid + ' filename: ' + filename + ' by user: ' + username
                + ', error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    return apiResponseController.sendSuccess(metadata, response);
};

// Add user to a project by giving them permissions on all of the project objects
// security: project authorization has confirmed user has write access for project
ProjectController.addPermissionsForUsername = async function(request, response) {
    const context = 'ProjectController.addPermissionsForUsername';
    var project_uuid = request.params.project_uuid;
    var username    = request.body.username;

    config.log.info(context, 'start, project: ' + project_uuid + ' for user: ' + username);

    // verify the user
    var result = await authController.verifyUser(username)
        .catch(function(error) {
            msg = 'error attempting to validate user: ' + username + ' error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    if (!result) {
        var msg = 'attempt to add invalid user: ' + username;
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 400, response);
    }

    // submit job to queue
    var projectData = { username: username, project_uuid: project_uuid };
    projectQueueManager.addUserToProject(projectData);

    return apiResponseController.sendSuccess('ok', response);
};

//
// Remove user frome a project by removing permissions on all of the project objects
// Verify the user then kick off task to queue
// The task processing code is in queues/projectQueueManager.js
//
// security: project authorization has confirmed user has write access for project
ProjectController.removePermissionsForUsername = async function(request, response) {
    var context = 'ProjectController.removePermissionsForUsername';
    var project_uuid = request.params.project_uuid;
    var username    = request.body.username;

    config.log.info(context, 'start, project: ' + project_uuid + ' for user: ' + username);

    // verify the user
    var result = await authController.verifyUser(username)
        .catch(function(error) {
            msg = 'error attempting to validate user: ' + username + ' error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    if (!result) {
        var msg = 'attempt to remove invalid user: ' + username;
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 400, response);
    }

    // submit job to queue
    var projectData = { username: username, project_uuid: project_uuid };
    projectQueueManager.removeUserFromProject(projectData);

    return apiResponseController.sendSuccess('ok', response);
};

//
//
//
ProjectController.validatePROV = function(request, response) {
    var context = 'ProjectController.validatePROV';
    var projectUuid = request.params.project_uuid;

    config.log.info(context, 'start, project: ' + projectUuid);

    // should be able to do this interactively
    // doing this requires querying Tapis about apps
    // pre-validate parameters for Tapis apps? can we parse the parameters?


    return apiResponseController.sendError('Not implemented.', 500, response);
};

ProjectController.checkPROVStatus = function(request, response) {
    var context = 'ProjectController.validatePROV';
    var projectUuid = request.params.project_uuid;

    config.log.info(context, 'start, project: ' + projectUuid);

    // store PROV model, then asynchronously validate it

    return apiResponseController.sendError('Not implemented.', 500, response);
};

ProjectController.executeWorkflow = async function(request, response) {
    var context = 'ProjectController.executeWorkflow';
    var projectUuid = request.params.project_uuid;
    var projectMetadata = request['project_metadata'];
    var audit_only = request.query.audit_only;
    var use_alternate_app = request.query.use_alternate_app;
    var obj = request.body;
    var msg = null;

    config.log.info(context, 'start, project: ' + projectUuid);

    var doc = new AnalysisDocument(obj['value']);
    config.log.info(context, 'analysis document:' + JSON.stringify(doc, null, 2));

    // validate, skip required check
    var errors = await doc.validate(projectUuid, use_alternate_app, true)
        .catch(function(error) {
            msg = config.log.error(context, 'Error while validating workflow.\n' + error);
        });
    if (errors.length > 0) {
        config.log.error(context, 'Workflow is not valid.\n' + JSON.stringify(doc, null, 2));
        return apiResponseController.sendError('Workflow is not valid.\n' + JSON.stringify(errors), 400, response);
    }

    // VDJServer customization, expand Repertoire and RepertoireGroup
    errors = await doc.expand_airr_types(projectMetadata)
        .catch(function(error) {
            msg = config.log.error(context, 'Error with expand_airr_types.\n' + error);
        });
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    config.log.info(context, 'analysis document after expand_airr_types:' + JSON.stringify(doc, null, 2));

    // VDJServer customization, expand JobFiles (previous analysis as input)
    errors = await doc.expand_archive_input(projectMetadata)
        .catch(function(error) {
            msg = config.log.error(context, 'Error with expand_archive_input.\n' + error);
        });
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    // validate again
    errors = await doc.validate(projectUuid, use_alternate_app, true)
        .catch(function(error) {
            let msg = 'Error while validating workflow.\n' + error;
            msg = config.log.error(context, msg);
            webhookIO.postToSlack(msg);
            return apiResponseController.sendError(msg, 500, response);
        });
    if (errors.length > 0) {
        config.log.error(context, 'Workflow with airr:type expansion is not valid.\n' + JSON.stringify(doc, null, 2));
        return apiResponseController.sendError('Workflow with airr:type expansion is not valid.\n' + JSON.stringify(errors), 500, response);
    }

    config.log.info(context, 'Workflow is valid.');
    if (audit_only === true) {
        return apiResponseController.sendSuccess('Workflow is valid.', response);
    }

    // update obj
    obj['value']['entity'] = doc.entity;
    obj['value']['uses'] = doc.uses;

    // create meta for analysis document
    config.log.info(context, 'create metadata for analysis document.');
    obj['value']['status'] = 'STARTED';
    var result = await tapisIO.createMetadataForProject(projectUuid, 'analysis_document', obj)
        .catch(function(error) {
            msg = config.log.error(context, 'Error while saving analysis document.\n' + error);
        });
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }
    config.log.info(context, 'result:' + JSON.stringify(result, null, 2));

    //
    // trigger job queue manager?
    jobQueueManager.triggerQueue();

    return apiResponseController.sendSuccess(result, response);
};

ProjectController.primaryAnalysis = async function(request, response) {
    var context = 'ProjectController.primaryAnalysis';
    var project_uuid = request.params.project_uuid;
    var analysis_uuid = request.params.analysis_uuid;
    var operation = request.body.operation;
    var msg = "";

    config.log.info(context, 'start, project: ' + project_uuid + ' analysis: ' + analysis_uuid + ' operation: ' + operation);

    // manage primary analysis
    let data = await tapisIO.getMetadataForProject(project_uuid, analysis_uuid)
        .catch(function(error) {
            msg = config.log.error(context, 'Error while retrieving analysis document: ' + analysis_uuid);
        });
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    // perform some checks
    // TODO: is there a primary analysis already?
    // TODO: AIRR TSV outputs
    // TODO: set data_processing_files
    if (data.length == 0)
        msg = config.log.error(context, 'Analysis document: ' + analysis_uuid + ' not found.');
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 400, response);
    }
    data = data[0];

    if (data['name'] != 'analysis_document')
        msg = config.log.error(context, 'Object: ' + analysis_uuid + ' is not an analysis_document.');
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 400, response);
    }

    // status must be FINISHED
    if (data['value']['status'] != 'FINISHED') {
        msg = config.log.error(context, 'Analysis: ' + analysis_uuid + ' is not in FINISHED state.');
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 400, response);
    }
    //console.log(JSON.stringify(data, null, 2));

    // get tapis job id
    let activity_key = 'vdjserver:activity:' + data['value']['workflow_mode'];
    let job_id = data['value']['activity'][activity_key]['vdjserver:job'];
    if (!job_id) {
        msg = config.log.error(context, 'Analysis: ' + analysis_uuid + 'is missing Tapis job id for activity: ' + activity_key);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 400, response);
    }

    // 
    let prov_output = await tapisIO.getProjectJobFileContents(project_uuid, analysis_uuid, job_id, 'provenance_output.json')
        .catch(function(error) {
            return Promise.reject(new Error('Analysis: ' + analysis_uuid + ' and job id: ' + job_id + ', could not read provenance_output.json'));
        });
    if (!prov_output['value'])
        return Promise.reject(new Error('Analysis: ' + analysis_uuid + ' and job id: ' + job_id + ', provenance_output.json is invalid format.'));
    if (!prov_output['value']['entity'])
        return Promise.reject(new Error('Analysis: ' + analysis_uuid + ' and job id: ' + job_id + ', provenance_output.json is invalid format.'));

    let tag_list = AnalysisDocument.getUniqueTagsForTool(prov_output['value']);
    console.log(tag_list);
    let airr_tsv = AnalysisDocument.getEntitiesWithTag(prov_output['value'], 'vdj_sequence_annotation', false);
    console.log(airr_tsv);
    config.log.info(context, 'total ' + airr_tsv.length + ' files for vdj_sequence_annotation.');
    let airr_tsv_by_rep_id = {};
    for (let i in airr_tsv)
        if (airr_tsv[i]['airr:Repertoire'])
            if (airr_tsv[i]['vdjserver:project_file'])
                airr_tsv_by_rep_id[airr_tsv[i]['airr:Repertoire']] = airr_tsv[i]['vdjserver:project_file'];
            else if (airr_tsv[i]['vdjserver:project_job_file'])
                airr_tsv_by_rep_id[airr_tsv[i]['airr:Repertoire']] = airr_tsv[i]['vdjserver:project_job_file'];
    let airr_tsv_list = Object.keys(airr_tsv_by_rep_id);
    config.log.info(context, 'total ' + airr_tsv_list.length + ' files for single repertoire for vdj_sequence_annotation.');
    console.log(airr_tsv_by_rep_id);

    // extract repertoires from the analysis
    let rep_ids = [];
    let group_ids = [];
    for (let e in data['value']['entity']) {
        if (data['value']['entity'][e]['airr:type'] == 'Repertoire') rep_ids.push(data['value']['entity'][e]['vdjserver:uuid']);
        if (data['value']['entity'][e]['airr:type'] == 'RepertoireGroup') group_ids.push(data['value']['entity'][e]['vdjserver:uuid']);
    }
    config.log.info(context, 'extracted ' + rep_ids.length + ' repertoires from the analysis.');
    config.log.info(context, 'extracted ' + group_ids.length + ' repertoire groups from the analysis.');
    console.log(group_ids);

    // get project repertoires
    var repertoireMetadata = await tapisIO.queryMetadataForProject(project_uuid, 'repertoire')
        .catch(function(error) {
            msg = config.log.error(context, 'Error while retrieving repertoires for project: ' + project_uuid);
        });
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }
    let reps_by_id = {};
    for (let r in repertoireMetadata) reps_by_id[repertoireMetadata[r]['uuid']] = repertoireMetadata[r];
    //console.log(JSON.stringify(reps_by_id, null ,2));

    // get project repertoire groups
    var groupMetadata = await tapisIO.queryMetadataForProject(project_uuid, 'repertoire_group')
        .catch(function(error) {
            msg = config.log.error(context, 'Error while retrieving repertoires for project: ' + project_uuid);
        });
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }
    let groups_by_id = {};
    for (let r in groupMetadata) groups_by_id[groupMetadata[r]['uuid']] = groupMetadata[r];
    //console.log(JSON.stringify(groups_by_id, null ,2));

    config.log.info(context, 'total ' + repertoireMetadata.length + ' repertoires in project.');
    config.log.info(context, 'total ' + groupMetadata.length + ' repertoire groups in project.');

    // check analysis repertoire groups are in the project
    let found = true;
    for (let i in group_ids) {
        if (!groups_by_id[group_ids[i]]) {
            found = false;
            msg += 'repertoire group: ' + group_ids[i] + ' from analysis: ' + analysis_uuid + ' not found in project.';
        }
    }
    if (!found) {
        msg = config.log.error(context, msg);
    }
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 400, response);
    }

    // expand the repertoire groups for complete repertoire list
    let expand_rep_dict = {};
    for (let i in rep_ids) {
        let rep_id = rep_ids[i];
        let rep = reps_by_id[rep_id];
        expand_rep_dict[rep_id] = rep;
    }
    for (let j in group_ids) {
        let group_id = group_ids[j];
        let group = groups_by_id[group_id];
        let group_reps = [];
        for (let i in group['value']['repertoires']) group_reps.push(group['value']['repertoires'][i]['repertoire_id']);
        config.log.info(context, 'total ' + group_reps.length + ' repertoires in group: ' + group_id);
        for (let i in group_reps) {
            let rep_id = group_reps[i];
            let rep = reps_by_id[rep_id];
            expand_rep_dict[rep_id] = rep;
        }
    }
    let complete_rep_list = Object.keys(expand_rep_dict);
    config.log.info(context, 'total ' + complete_rep_list.length + ' analysis repertoires.');

    // completed list of analysis repertoires, check they are in the project
    found = true;
    for (let rep_id in expand_rep_dict) {
        if (!reps_by_id[rep_id]) {
            found = false;
            msg += 'repertoire: ' + rep_id + ' from analysis: ' + analysis_uuid + ' not found in project.';
        }
    }
    if (!found) {
        msg = config.log.error(context, msg);
    }
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 400, response);
    }

    // get existing data processing objects
    var dps = await tapisIO.queryMetadataForProject(project_uuid, 'data_processing')
        .catch(function(error) {
            msg = config.log.error(context, 'Error while retrieving data_processing objects for project: ' + project_uuid);
        });
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }
    let dps_by_id = {};
    for (let d in dps) dps_by_id[dps[d]['uuid']] = dps[d]['uuid'];
    config.log.info(context, 'project has ' + dps.length + ' data_processing records.');
    //console.log(JSON.stringify(dps, null ,2));

    // special case: if there are no existing data_processing records

    // loop through analysis repertoires
    var dpschema = airr.get_schema('DataProcessing');
    for (let rep_id in expand_rep_dict) {
        let rep = expand_rep_dict[rep_id];
        let dp_id = null;
        //console.log(JSON.stringify(rep['value'], null, 2));
        if (rep['value']['data_processing'] && rep['value']['data_processing'][0] && rep['value']['data_processing'][0]['vdjserver_uuid'])
            dp_id = rep['value']['data_processing'][0]['vdjserver_uuid'];
        let dp = null;
        if (dp_id) dp = dps_by_id[dp_id];

        let delete_dp = false;
        let create_dp = true;
        switch (operation) {
            case 'remove': {
                create_dp = false;
                if (dp) {
                    config.log.info(context, 'removing data_processing: ' + dp_id);
                    delete_dp = true;
                } else {
                    config.log.info(context, 'no data_processing to remove for repertoire: ' + rep_id);
                }
                break;
            }
            case 'replace': {
                if (dp) {
                    delete_dp = true;
                }
                break;
            }
            case 'ignore': {
                if (dp) {
                    delete_dp = false;
                    create_dp = false;
                }
                break;
            }
        }

        if (delete_dp) {
            // delete data_procesing
            await tapisIO.deleteMetadataForProject(project_uuid, dp_id)
                .catch(function(error) {
                    msg = config.log.error(context, 'project: ' + project_uuid + ', error: ' + error);
                    webhookIO.postToSlack(msg);
                    return apiResponseController.sendError(msg, 500, response);
                });
            config.log.info(context, 'removed data processing: ' + dp_id);
        }

        // create the AIRR data_processing object
        if (create_dp) {
            let obj = dpschema.template();
            obj['analysis_provenance_id'] = analysis_uuid;
            obj['primary_annotation'] = true;
            if (airr_tsv_by_rep_id[rep_id]) obj['data_processing_files'] = [ airr_tsv_by_rep_id[rep_id] ];
            else {
                msg = config.log.error(context, 'repertoire: ' + rep_id + ' does not have any data_processing_files. INVALID but ignoring.');
                webhookIO.postToSlack(msg);
                msg = null;
            }

            dp = await tapisIO.createMetadataForProject(project_uuid, 'data_processing', { "value": obj }, 'data_processing_id')
                .catch(function(error) {
                    msg = config.log.error(context, 'project: ' + project_uuid + ', error: ' + error);
                    webhookIO.postToSlack(msg);
                    return apiResponseController.sendError(msg, 500, response);
                });
            dp_id = dp['uuid'];
            console.log(dp);
            config.log.info(context, 'created data processing: ' + dp_id);
        }

        // update data_processing in the repertoire
        if (operation == 'remove') rep['value']['data_processing'][0]['vdjserver_uuid'] = null;
        else rep['value']['data_processing'][0]['vdjserver_uuid'] = dp_id;
        console.log(dp_id);
        //console.log(JSON.stringify(rep['value'], null, 2));
        await tapisIO.updateDocument(rep['uuid'], rep['name'], rep['value'])
            .catch(function(error) {
                msg = config.log.error(context, 'tapisIO.updateDocument error' + error);
            });
        if (msg) {
            webhookIO.postToSlack(msg);
            return apiResponseController.sendError(msg, 500, response);
        }
    }

    // update the analysis document
    if (operation == 'remove') {
        // remove any remaining data_processings
        var dps = await tapisIO.queryMetadataForProject(project_uuid, 'data_processing')
            .catch(function(error) {
                msg = config.log.error(context, 'Error while retrieving data_processing objects for project: ' + project_uuid);
            });
        if (msg) {
            webhookIO.postToSlack(msg);
            return apiResponseController.sendError(msg, 500, response);
        }
        config.log.info(context, 'project has ' + dps.length + ' extraneous data_processing records.');
        if (dps.length > 0) {
            for (let i in dps) {
                let dp_id = dps[i]['uuid'];
                await tapisIO.deleteMetadataForProject(project_uuid, dp_id)
                    .catch(function(error) {
                        msg = config.log.error(context, 'project: ' + project_uuid + ', error: ' + error);
                        webhookIO.postToSlack(msg);
                        return apiResponseController.sendError(msg, 500, response);
                    });
                config.log.info(context, 'deleted extraneous data processing: ' + dp_id);
            }
        }

        data['value']['primary'] = false;
    } else
        data['value']['primary'] = true;

    let analysis_obj = await tapisIO.updateDocument(data['uuid'], data['name'], data['value'])
        .catch(function(error) {
            msg = config.log.error(context, 'tapisIO.updateDocument error' + error);
        });
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    config.log.info(context, 'success end, project: ' + project_uuid + ' analysis: ' + analysis_uuid + ' operation: ' + operation);
    return apiResponseController.sendSuccess(analysis_obj, response);
};

ProjectController.getPendingPROV = function(request, response) {
    var context = 'ProjectController.getPendingPROV';
    var projectUuid = request.params.project_uuid;

    config.log.info(context, 'start, project: ' + projectUuid);

    // query list of pending PROV executions

    return apiResponseController.sendError('Not implemented.', 500, response);
};

// archive (soft delete) an analysis
// project needs to be in writable state
ProjectController.archiveWorkflow = async function(request, response) {
    var context = 'ProjectController.archiveWorkflow';
    var project_uuid = request.params.project_uuid;
    var analysis_uuid = request.params.analysis_uuid;
    var projectMetadata = request['project_metadata'];
    var msg = null;

    config.log.info(context, 'start, project: ' + project_uuid + ' archive analysis: ' + analysis_uuid);

    // get analysis document
    let metadata = await tapisIO.getMetadataForProject(project_uuid, analysis_uuid)
        .catch(function(error) {
            msg = config.log.error(context, 'Error while retrieving analysis document: ' + analysis_uuid);
        });
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    // record with uuid not found, so return 404
    if (metadata.length == 0)
        msg = config.log.error(context, 'Analysis document: ' + analysis_uuid + ' not found.');
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 400, response);
    }
    metadata = metadata[0];

    if (metadata['name'] != 'analysis_document') return apiResponseController.sendError('Not a valid analysis document', 400, response);

    let end_states = ['FINISHED', 'FAILED', 'CANCELLED'];
    if (!end_states.includes(metadata['value']['status']))
        return apiResponseController.sendError('Analysis document not in a valid state (' + metadata['value']['status'] + ')', 400, response);

    if (metadata['value']['primary'])
        return apiResponseController.sendError('Cannot archive a primary analysis, remove as primary first.', 400, response);

    metadata['name'] = 'archived_analysis';
    await tapisIO.updateDocument(metadata.uuid, metadata.name, metadata.value)
        .catch(function(error) {
            msg = 'tapisIO.updateDocument error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    config.log.info(context, 'analysis ' + analysis_uuid + ' has been archived.');
    return apiResponseController.sendSuccess('analysis has been archived.', response);
};

// unarchive an analysis
// project needs to be in writable state
ProjectController.unarchiveWorkflow = async function(request, response) {
    var context = 'ProjectController.unarchiveWorkflow';
    var project_uuid = request.params.project_uuid;
    var analysis_uuid = request.params.analysis_uuid;
    var projectMetadata = request['project_metadata'];
    var msg = null;

    config.log.info(context, 'start, project: ' + project_uuid + ' unarchive analysis: ' + analysis_uuid);

    // get analysis document
    let metadata = await tapisIO.getMetadataForProject(project_uuid, analysis_uuid)
        .catch(function(error) {
            msg = config.log.error(context, 'Error while retrieving analysis document: ' + analysis_uuid);
        });
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    // record with uuid not found, so return 404
    if (metadata.length == 0)
        msg = config.log.error(context, 'Analysis document: ' + analysis_uuid + ' not found.');
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 400, response);
    }
    metadata = metadata[0];

    if (metadata['name'] != 'archived_analysis') return apiResponseController.sendError('Not an archived analysis document', 400, response);

    metadata['name'] = 'analysis_document';
    await tapisIO.updateDocument(metadata.uuid, metadata.name, metadata.value)
        .catch(function(error) {
            msg = 'tapisIO.updateDocument error: ' + error;
        });
    if (msg) {
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    config.log.info(context, 'analysis ' + analysis_uuid + ' has been unarchived.');
    return apiResponseController.sendSuccess('analysis has been unarchived.', response);
};

//
// Generate visualizations
//

// This end point is a proxy for the plumber API to generate R visualizations.
// Instead of worrying about how to secure the plumber API end points and/or
// do authorization in R, we keep the API private. The plumber API is only
// accessible by docker services and not the public client/browser.
//
// Authorization for the generateVisualization end point is secured in the
// normal way for project access.

ProjectController.generateVisualization = async function(request, response) {
    var context = 'ProjectController.generateVisualization';
    var projectUuid = request.params.project_uuid;
    var visualization = request.body.visualization;
    var uuid = uuidv4();
    var repertoire_id = request.body.repertoire_id;
    var repertoire_group_id = request.body.repertoire_group_id;
    var processing_stage = request.body.processing_stage;

    config.log.info(context, 'start ' + visualization['name'] + ', project: ' + projectUuid
        + ' with uuid: ' + uuid);
    config.log.info(context, 'repertoire_id: ' + repertoire_id);
    config.log.info(context, 'repertoire_group_id: ' + repertoire_group_id);
    config.log.info(context, 'processing_stage: ' + processing_stage);

    // TODO: verify the data requested in the visualization request is accessible by user/project

//    var accessToken = authController.extractToken();
//    console.log(accessToken);

    var requestSettings = {
        url: 'http://' + 'vdj-plumber:8000' + '/plumber/v1/',
        method: 'GET'
    };

    // TODO: replace with axios

//     switch (visualization['name']) {
//         case 'mutational_hedgehog':
//             requestSettings['url'] += visualization['name'] + '?uuid=' + uuid;
//             return requestLib(requestSettings).pipe(response);
//         case 'heartbeat':
//         default:
//             requestSettings['url'] += 'mean';
//             return requestLib(requestSettings).pipe(response);
//     }

/*
    var postData = {
        a: 5,
        b: 7
    };

    var requestSettings = {
        url: 'http://' + 'vdj-plumber:8000' + '/plumber/v1/sum',
        method: 'POST',
        data: postData,
        headers: {
            'Content-Type': 'application/json'
        }
    }; */


//    return requestLib(requestSettings).pipe(response);
};


//
// Publish project to community data
//

// Publishing a project involves changing the project metadata name from
// private_project to public_project. Permission aren't changed.

ProjectController.publishProject = async function(request, response) {
    var context = 'ProjectController.publishProject';
    var projectUuid = request.params.project_uuid;
    var projectMetadata = request['project_metadata'];
    var username = request['user']['username'];
    var msg = null;

    if (! projectMetadata['value']['study_id']) {
        msg = 'project ' + projectUuid + ' needs a valid, non-blank study ID in order to be published.';
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 400, response);
    }

    if (projectMetadata.name == 'private_project') {
        projectMetadata.name = 'public_project';
        await tapisIO.updateDocument(projectMetadata.uuid, projectMetadata.name, projectMetadata.value, null)
            .catch(function(error) {
                msg = 'got error for ' + username
                    + ', error: ' + error;
            });
        if (msg) {
            msg = config.log.error(context, msg);
            webhookIO.postToSlack(msg);
            return apiResponseController.sendError(msg, 500, response);
        }

        config.log.info(context, 'project ' + projectUuid + ' has been published.');
        return apiResponseController.sendSuccess('project has been published.', response);
    } else {
        msg = 'project ' + projectUuid + ' is not in an publishable state.';
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 400, response);
    }
};

//
// Unpublish project to community data
//

ProjectController.unpublishProject = async function(request, response) {
    var context = 'ProjectController.unpublishProject';
    var projectUuid = request.params.project_uuid;
    var projectMetadata = request['project_metadata'];
    var username = request['user']['username'];
    var msg = null;

    if (projectMetadata.name == 'public_project') {
        projectMetadata.name = 'private_project';
        await tapisIO.updateDocument(projectMetadata.uuid, projectMetadata.name, projectMetadata.value, null)
            .catch(function(error) {
                msg = 'got error for ' + username
                    + ', error: ' + error;
            });
        if (msg) {
            msg = config.log.error(context, msg);
            webhookIO.postToSlack(msg);
            return apiResponseController.sendError(msg, 500, response);
        }

        config.log.info(context, 'project ' + projectUuid + ' has been unpublished.');
        return apiResponseController.sendSuccess('project has been unpublished.', response);
    } else {
        msg = 'project ' + projectUuid + ' is not in a published state.';
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 400, response);
    }
};

//
// Archive (soft delete) project
// This changes the name so it does not show up in normal project queries
// None of the other metadata/files/jobs are modified
//
ProjectController.archiveProject = async function(request, response) {
    var context = 'ProjectController.archiveProject';
    var projectUuid = request.params.project_uuid;
    var projectMetadata = request['project_metadata'];
    var username = request['user']['username'];
    var msg = null;

    if (projectMetadata.name == 'private_project') {
        projectMetadata.name = 'archived_project';
        //console.log(projectMetadata);
        await tapisIO.updateDocument(projectMetadata.uuid, projectMetadata.name, projectMetadata.value, null)
            .catch(function(error) {
                msg = 'got error for ' + username
                    + ', error: ' + error;
            });
        if (msg) {
            msg = config.log.error(context, msg);
            webhookIO.postToSlack(msg);
            return apiResponseController.sendError(msg, 500, response);
        }

        config.log.info(context, 'project ' + projectUuid + ' has been archived.');
        return apiResponseController.sendSuccess('project has been archived.', response);
    } else {
        msg = 'project ' + projectUuid + ' is not in an archivable state.';
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 400, response);
    }
};

//
// Unarchive (soft delete) project
// This changes the name back to normal private project
//
ProjectController.unarchiveProject = async function(request, response) {
    var context = 'ProjectController.unarchiveProject';
    var projectUuid = request.params.project_uuid;
    var projectMetadata = request['project_metadata'];
    var username = request['user']['username'];
    var msg = null;

    if (projectMetadata.name == 'archived_project') {
        projectMetadata.name = 'private_project';
        //console.log(projectMetadata);
        await tapisIO.updateDocument(projectMetadata.uuid, projectMetadata.name, projectMetadata.value, null)
            .catch(function(error) {
                msg = 'got error for ' + username
                    + ', error: ' + error;
            });
        if (msg) {
            msg = config.log.error(context, msg);
            webhookIO.postToSlack(msg);
            return apiResponseController.sendError(msg, 500, response);
        }

        config.log.info(context, 'project ' + projectUuid + ' has been unarchived.');
        return apiResponseController.sendSuccess('project has been unarchived.', response);
    } else {
        msg = 'project ' + projectUuid + ' is not in an archived state.';
        msg = config.log.error(context, msg);
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 400, response);
    }
};

//
// Purge (hard delete) project
// This permanently deletes everything for the project
// Right now this can only be called by an admin
//
ProjectController.purgeProject = async function(request, response) {
    var projectUuid = request.params.project_uuid;
    var msg = null;

    // TODO: the project must be already archived

    return apiResponseController.sendError('Not implemented', 500, response);
};

//
// Import/export metadata
//

//
// Importing is complicated as we need to normalize the objects in the AIRR metadata file
//
ProjectController.importMetadata = async function(request, response) {
    var context = 'ProjectController.importMetadata';
    var projectUuid = request.params.project_uuid;
    var fileName = request.body.filename;
    var operation = request.body.operation;

    config.log.info(context, 'start, project: ' + projectUuid + ' file: ' + fileName + ' operation: ' + operation);

    var json_parse_msg, yaml_parse_msg;
    var msg = null;
    var data = null;
    var repList = null;
    var existingRepertoires = {};
    var existingJobs = {};
    var existingDPs = {};
    var existingDPs_by_job = {};
    var existingSubjects = {};
    var existingSamples = null;
    var repertoires = [];
    var subjects = {};
    var samples = [];
    var data_processes = [];

    // get metadata to import
    var fileData = await tapisIO.getProjectFileContents(projectUuid, fileName)
        .catch(function(error) {
            msg = config.log.error(context, 'project: ' + projectUuid + ', error: ' + error);
            webhookIO.postToSlack(msg);            
            return apiResponseController.sendError(msg, 500, response);
        });
    // somehow in Tapis V3, the file data is coming back already as a parsed json object
    // TODO: what about yaml?
    data = fileData;

    if (! data) {
        msg = config.log.error(context, 'Could not read import file contents.');
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 400, response);
    }
    config.log.info(context, 'parse file contents');

    // get existing repertoires
    var _reps = await tapisIO.queryMetadataForProject(projectUuid, 'repertoire')
        .catch(function(error) {
            msg = config.log.error(context, 'project: ' + projectUuid + ', error: ' + error);
            webhookIO.postToSlack(msg);            
            return apiResponseController.sendError(msg, 500, response);
        });

    for (let r in _reps) {
        existingRepertoires[_reps[r]['uuid']] = _reps[r]['value'];
    }

    // get existing jobs
    // TODO: redesign for analysis provenance
//     var _jobs = await tapisIO.getJobsForProject(projectUuid)
//         .catch(function(error) {
//             msg = config.log.error(context, 'project: ' + projectUuid + ', error: ' + error);
//             webhookIO.postToSlack(msg);            
//             return apiResponseController.sendError(msg, 500, response);
//         });
// 
//     for (let r in _jobs) {
//         existingJobs[_jobs[r]['id']] = _jobs[r];
//     }
// 
    // get existing data processing objects
    var _dps = await tapisIO.queryMetadataForProject(projectUuid, 'data_processing')
        .catch(function(error) {
            msg = config.log.error(context, 'project: ' + projectUuid + ', error: ' + error);
            webhookIO.postToSlack(msg);            
            return apiResponseController.sendError(msg, 500, response);
        });

    for (let r in _dps) {
        existingDPs[_dps[r]['uuid']] = _dps[r]['value'];
        existingDPs_by_job[_dps[r]['value']['data_processing_id']] = _dps[r]['uuid'];
    }

    // Do some error checking

    repList = data['Repertoire'];
    if (! repList) {
        msg = config.log.error(context, 'file is not valid AIRR repertoire metadata, missing Repertoire key');
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 400, response);
    }

    config.log.info(context, 'file contains ' + repList.length + ' repertoires');

    // check no existing repertoire ids for append
    if (operation == 'append') {
        for (var r in repList) {
            if (repList[r]['repertoire_id']) {
                config.log.info(context, 'Repertoire has an assigned repertoire_id, setting to null');
                repList[r]['repertoire_id'] = null;
            }
        }
    }

    // check that repertoire ids are valid for replace
    if (operation == 'replace') {
        for (var r in repList) {
            if (repList[r]['repertoire_id']) {
                if (! existingRepertoires[repList[r]['repertoire_id']]) {
                    config.log.info(context, 'Repertoire has unknown repertoire_id, setting to null');
                    repList[r]['repertoire_id'] = null;
                }
            }
        }
    }

    for (let r in repList) {
        // check that data processing records are valid
        var found = false;
        for (let dp in repList[r]['data_processing']) {
            if (repList[r]['data_processing'][dp]['primary_annotation']) found = true;
            /* disable for now
            if (repList[r]['data_processing'][dp]['data_processing_id']) {
                if (! existingJobs[repList[r]['data_processing'][dp]['data_processing_id']]) {
                    msg = 'Repertoire has invalid data_processing_id: ' + repList[r]['data_processing'][dp]['data_processing_id'];
                    data = null;
                    return;
                }
            }
            if (repList[r]['data_processing'][dp]['analysis_provenance_id']) {
                if (! existingDPs[repList[r]['data_processing'][dp]['analysis_provenance_id']]) {
                    msg = 'Repertoire has invalid analysis_provenance_id: ' + repList[r]['data_processing'][dp]['analysis_provenance_id'];
                    data = null;
                    return;
                }
            } */
        }
        if ((repList[r]['data_processing'].length > 0) && (!found)) {
            msg = config.log.error(context, 'Repertoire has no data_processing marked as primary_annotation');
            webhookIO.postToSlack(msg);
            return apiResponseController.sendError(msg, 400, response);
        }

        // check that subjects have ids
        if ((! repList[r]['subject']['subject_id']) || (repList[r]['subject']['subject_id'].length == 0)) {
            msg = config.log.error(context, 'Repertoire has subject with missing or blank subject_id');
            webhookIO.postToSlack(msg);
            return apiResponseController.sendError(msg, 400, response);
        }
    }

    // TODO: should we update the project/study metadata?
    // Let's assume it was entered in the GUI...

    // normalize the study
    for (let r in repList) {
        repList[r]['study'] = { vdjserver_uuid: projectUuid };
    }

    // get existing subjects
    var _subjects = await tapisIO.queryMetadataForProject(projectUuid, 'subject')
        .catch(function(error) {
            msg = config.log.error(context, 'project: ' + projectUuid + ', error: ' + error);
            webhookIO.postToSlack(msg);            
            return apiResponseController.sendError(msg, 500, response);
        });
    config.log.info(context, _subjects.length + ' existing subjects');

    for (let r in _subjects) {
        existingSubjects[_subjects[r]['value']['subject_id']] = _subjects[r]['uuid'];
    }

    // pull out the subjects
    for (let r in repList) {
        let rep = repList[r];
        let obj = existingSubjects[rep['subject']['subject_id']];
        if (obj) {
            if (operation == 'replace')
                // need to update the existing subject
                subjects[rep['subject']['subject_id']] = rep['subject'];
        } else {
            // new subject, need to add
            subjects[rep['subject']['subject_id']] = rep['subject'];
        }
    }

    var subjectList = [];
    for (var r in subjects) {
        subjectList.push(subjects[r]);
    }

    config.log.info(context, 'creating/updating ' + subjectList.length + ' subjects');
    for (let i = 0; i < subjectList.length; i++) {
        let entry = subjectList[i];
        entry['genotype'] = null; // TODO: hack as we don't support genotype yet
        if (entry['vdjserver_uuid']) delete entry['vdjserver_uuid']; // old schema
        if (existingSubjects[entry['subject_id']])
            await tapisIO.updateMetadataForProject(projectUuid, existingSubjects[entry['subject_id']], { "value": entry })
                .catch(function(error) {
                    msg = config.log.error(context, 'project: ' + projectUuid + ', error: ' + error);
                    webhookIO.postToSlack(msg);            
                    return apiResponseController.sendError(msg, 500, response);
                });
        else
            await tapisIO.createMetadataForProject(projectUuid, 'subject', { "value": entry })
                .catch(function(error) {
                    msg = config.log.error(context, 'project: ' + projectUuid + ', error: ' + error);
                    webhookIO.postToSlack(msg);            
                    return apiResponseController.sendError(msg, 500, response);
                });
    }

    // do we need to delete any subjects
    let deleteList = [];
    if (operation == 'replace') {
        // if its existing subject but not among the subjects to be imported
        for (let r in existingSubjects) {
            if (! subjects[r]) deleteList.push(existingSubjects[r]);
        }
    }

    config.log.info(context, 'deleting ' + deleteList.length + ' old subjects');
    // delete subjects
    for (let i = 0; i < deleteList.length; i++) {
        let entry = deleteList[i];
        await tapisIO.deleteMetadataForProject(projectUuid, entry['uuid'])
            .catch(function(error) {
                msg = config.log.error(context, 'project: ' + projectUuid + ', error: ' + error);
                webhookIO.postToSlack(msg);            
                return apiResponseController.sendError(msg, 500, response);
            });
    }

    // get existing subjects
    _subjects = await tapisIO.queryMetadataForProject(projectUuid, 'subject')
        .catch(function(error) {
            msg = config.log.error(context, 'project: ' + projectUuid + ', error: ' + error);
            webhookIO.postToSlack(msg);            
            return apiResponseController.sendError(msg, 500, response);
        });

    for (let r in _subjects) {
        existingSubjects[_subjects[r]['value']['subject_id']] = _subjects[r]['uuid'];
    }
    config.log.info(context, _subjects.length + ' total subjects');

    // normalize the subjects
    for (let r in repList) {
        let obj = existingSubjects[repList[r]['subject']['subject_id']];
        if (! obj) {
            msg = config.log.error(context, 'Cannot find subject: ' + repList[r]['subject']['subject_id'] + ' for repertoire');
            webhookIO.postToSlack(msg);
            return apiResponseController.sendError(msg, 400, response);
        }
        repList[r]['subject'] = { vdjserver_uuid: obj };
    }

    // get existing samples
    var _samples = await tapisIO.queryMetadataForProject(projectUuid, 'sample_processing')
        .catch(function(error) {
            msg = config.log.error(context, 'project: ' + projectUuid + ', error: ' + error);
            webhookIO.postToSlack(msg);            
            return apiResponseController.sendError(msg, 500, response);
        });
    config.log.info(context, _samples.length + ' existing samples');

    // find any samples to be deleted
    // if replace operation, delete all and create new records
    // if append operation, nothing to delete
    deleteList = [];
    if (operation == 'replace') {
        // we delete all the existing ones
        for (let r in _samples) deleteList.push(_samples[r]['uuid']);
    }

    config.log.info(context, 'deleting ' + deleteList.length + ' old samples');
    // delete samples
    for (let i = 0; i < deleteList.length; i++) {
        let entry = deleteList[i];
        await tapisIO.deleteMetadataForProject(projectUuid, entry)
            .catch(function(error) {
                msg = config.log.error(context, 'project: ' + projectUuid + ', error: ' + error);
                webhookIO.postToSlack(msg);            
                return apiResponseController.sendError(msg, 500, response);
            });
    }

    samples = [];
    for (let r in repList) {
        for (let s in repList[r]['sample']) {
            samples.push({ rep: r, sample: repList[r]['sample'][s]});
        }
    }

    config.log.info(context, 'creating ' + samples.length + ' samples');
    // create samples
    for (let i = 0; i < samples.length; i++) {
        let entry = samples[i];
        if (entry['sample']['vdjserver_uuid']) delete entry['sample']['vdjserver_uuid']; // old schema
        let object = await tapisIO.createMetadataForProject(projectUuid, 'sample_processing', { "value": entry['sample'] }, 'sample_processing_id')
            .catch(function(error) {
                msg = config.log.error(context, 'project: ' + projectUuid + ', error: ' + error);
                webhookIO.postToSlack(msg);            
                return apiResponseController.sendError(msg, 500, response);
            });
        entry['uuid'] = object['uuid'];
    }

    // normalize the samples
    for (let r in repList) repList[r]['sample'] = [];
    for (let s in samples) {
        let rep = repList[samples[s]['rep']];
        rep['sample'].push({ vdjserver_uuid: samples[s]['uuid'] });
    }

    // find any data_processing to be deleted
    // if replace operation, delete all and create new records
    // if append operation, nothing to delete
    deleteList = [];
    if (operation == 'replace') {
        // we delete all the existing ones
        for (let r in existingDPs) deleteList.push(r);
    }

    config.log.info(context, 'deleting ' + deleteList.length + ' old data processing');
    // delete data processing
    for (let i = 0; i < deleteList.length; i++) {
        let entry = deleteList[i];
        await tapisIO.deleteMetadataForProject(projectUuid, entry)
            .catch(function(error) {
                msg = config.log.error(context, 'project: ' + projectUuid + ', error: ' + error);
                webhookIO.postToSlack(msg);            
                return apiResponseController.sendError(msg, 500, response);
            });
    }

    data_processes = [];
    for (var r in repList) {
        for (var dp in repList[r]['data_processing']) {
            data_processes.push({ rep: r, dp: repList[r]['data_processing'][dp]});
        }
    }

    config.log.info(context, 'creating ' + data_processes.length + ' data processing');
    for (let i = 0; i < data_processes.length; i++) {
        let entry = data_processes[i];
        if (entry['dp']['vdjserver_uuid']) delete entry['dp']['vdjserver_uuid']; // old schema
        let object = await tapisIO.createMetadataForProject(projectUuid, 'data_processing', { "value": entry['dp'] })
            .catch(function(error) {
                msg = config.log.error(context, 'project: ' + projectUuid + ', error: ' + error);
                webhookIO.postToSlack(msg);            
                return apiResponseController.sendError(msg, 500, response);
            });
        entry['uuid'] = object['uuid'];
    }

    // normalize the data processing
    for (let r in repList) repList[r]['data_processing'] = [];
    for (let dp in data_processes) {
        let rep = repList[data_processes[dp]['rep']];
        rep['data_processing'].push({ vdjserver_uuid: data_processes[dp]['uuid'] });
    }

    // now the repertoires are finally normalized

    // find any repertoires to be deleted
    // if replace operation, delete ones not in list
    // if append operation, nothing to delete
    deleteList = [];
    if (operation == 'replace') {
        for (let r in repList) {
            if (repList[r]['repertoire_id']) {
                if (existingRepertoires[repList[r]['repertoire_id']]) {
                    delete existingRepertoires[repList[r]['repertoire_id']];
                }
            }
        }
        // any remaining are to be deleted
        for (let r in existingRepertoires) deleteList.push(r);
    }

    config.log.info(context, 'deleting ' + deleteList.length + ' old repertoires');
    // delete repertoires
    for (let i = 0; i < deleteList.length; i++) {
        let entry = deleteList[i];
        await tapisIO.deleteMetadataForProject(projectUuid, entry)
            .catch(function(error) {
                msg = config.log.error(context, 'project: ' + projectUuid + ', error: ' + error);
                webhookIO.postToSlack(msg);            
                return apiResponseController.sendError(msg, 500, response);
            });
    }

    config.log.info(context, 'creating/updating ' + repList.length + ' repertoires');
    // create/update repertoires
    for (let i = 0; i < repList.length; i++) {
        let entry = repList[i];
        if (entry['repertoire_id'])
            await tapisIO.updateMetadataForProject(projectUuid, entry['repertoire_id'], { "value": entry })
                .catch(function(error) {
                    msg = config.log.error(context, 'project: ' + projectUuid + ', error: ' + error);
                    webhookIO.postToSlack(msg);            
                    return apiResponseController.sendError(msg, 500, response);
                });
        else
            await tapisIO.createMetadataForProject(projectUuid, 'repertoire', { "value": entry })
                .catch(function(error) {
                    msg = config.log.error(context, 'project: ' + projectUuid + ', error: ' + error);
                    webhookIO.postToSlack(msg);            
                    return apiResponseController.sendError(msg, 500, response);
                });
    }

    // get existing repertoires
    _reps = await tapisIO.queryMetadataForProject(projectUuid, 'repertoire')
        .catch(function(error) {
            msg = config.log.error(context, 'project: ' + projectUuid + ', error: ' + error);
            webhookIO.postToSlack(msg);            
            return apiResponseController.sendError(msg, 500, response);
        });
    config.log.info(context, 'updating repertoire_ids');

    // need to make sure each has repertoire_id
    for (let r in _reps) _reps[r]['value']['repertoire_id'] = _reps[r]['uuid'];

    // create/update repertoires
    for (let i = 0; i < _reps.length; i++) {
        let entry = _reps[i];
        await tapisIO.updateMetadataForProject(projectUuid, entry['uuid'], entry)
            .catch(function(error) {
                msg = config.log.error(context, 'project: ' + projectUuid + ', error: ' + error);
                webhookIO.postToSlack(msg);            
                return apiResponseController.sendError(msg, 500, response);
            });
    }

    config.log.info(context, 'successfully imported metadata');
    apiResponseController.sendSuccess('Successfully imported metadata', response);
};

ProjectController.gatherRepertoireMetadataForProject = async function(username, projectUuid, keep_uuids) {
    var context = 'ProjectController.gatherRepertoireMetadataForProject';

    var msg = null;
    var repertoireMetadata = [];
    var subjectMetadata = {};
    var sampleMetadata = {};
    var dpMetadata = {};
    var projectMetadata = null;

    return ServiceAccount.getToken()
        .then(function(token) {
            // get the project metadata
            return tapisIO.getAllProjectMetadata(username, projectUuid);
        })
        .then(function(_projectMetadata) {
            // 404 not found
            if (_projectMetadata.length == 0) return Promise.reject(new Error('project: ' + projectUuid + ' not found.'));
            // yikes!
            if (_projectMetadata.length != 1) return Promise.reject(new Error('internal error, multiple records have the same uuid.'));

            projectMetadata = _projectMetadata[0];

            // get repertoire objects
            return tapisIO.queryMetadataForProject(projectUuid, 'repertoire');
        })
        .then(function(models) {
            config.log.info(context, 'gathered ' + models.length + ' repertoires.');

            // put into AIRR format
            var study = projectMetadata.value;
            var schema = airr.get_schema('Repertoire');
            var blank = schema.template();
            //console.log(JSON.stringify(study, null, 2));
            //console.log(JSON.stringify(blank, null, 2));

            if (!keep_uuids) delete study['vdjserver'];
            else {
                if (! study['vdjserver']) study['vdjserver'] = {};
                study['vdjserver']['vdjserver_uuid'] = projectUuid;
            }

            for (var i in models) {
                var model = models[i].value;
                model['repertoire_id'] = models[i].uuid;
                model['study'] = study;
                repertoireMetadata.push(model);
            }

            // get subject objects
            return tapisIO.queryMetadataForProject(projectUuid, 'subject');
        })
        .then(function(models) {
            config.log.info(context, 'gathered ' + models.length + ' subjects.');

            for (var i in models) {
                subjectMetadata[models[i].uuid] = models[i].value;
            }

            // get sample processing objects
            return tapisIO.queryMetadataForProject(projectUuid, 'sample_processing');
        })
        .then(function(models) {
            config.log.info(context, 'gathered ' + models.length + ' sample processings.');

            for (var i in models) {
                sampleMetadata[models[i].uuid] = models[i].value;
            }

            // get data processing objects
            return tapisIO.queryMetadataForProject(projectUuid, 'data_processing');
        })
        .then(function(models) {
            config.log.info(context, 'gathered ' + models.length + ' data processings.');
             for (var i in models) {
                dpMetadata[models[i].uuid] = models[i].value;
            }
        })
        .then(function() {
            var dpschema = airr.get_schema('DataProcessing');

            // put into AIRR format
            for (var i in repertoireMetadata) {
                var rep = repertoireMetadata[i];
                var subject = subjectMetadata[rep['subject']['vdjserver_uuid']];
                if (! subject) {
                    console.error('VDJ-API ERROR: tapisIO.gatherRepertoireMetadataForProject, cannot collect subject: '
                                  + rep['subject']['vdjserver_uuid'] + ' for repertoire: ' + rep['repertoire_id']);
                }
                if (!keep_uuids) delete subject['value']['vdjserver'];
                else {
                    if (! subject['vdjserver']) subject['vdjserver'] = {};
                    subject['vdjserver']['vdjserver_uuid'] = rep['subject']['vdjserver_uuid'];
                }
                rep['subject'] = subject;

                var samples = [];
                for (var j in rep['sample']) {
                    var sample = sampleMetadata[rep['sample'][j]['vdjserver_uuid']];
                    if (! sample) {
                        console.error('VDJ-API ERROR: tapisIO.gatherRepertoireMetadataForProject, cannot collect sample: '
                                      + rep['sample'][j]['vdjserver_uuid'] + ' for repertoire: ' + rep['repertoire_id']);
                    }
                    if (!keep_uuids) delete sample['vdjserver'];
                    else {
                        if (! sample['vdjserver']) sample['vdjserver'] = {};
                        sample['vdjserver']['vdjserver_uuid'] = rep['sample'][j]['vdjserver_uuid'];
                    }
                    samples.push(sample);
                }
                rep['sample'] = samples;

                var dps = [];
                for (var j in rep['data_processing']) {
                    // can be null if no analysis has been done
                    if (rep['data_processing'][j]['vdjserver_uuid']) {
                        var dp = dpMetadata[rep['data_processing'][j]['vdjserver_uuid']];
                        if (! dp) {
                            console.error('VDJ-API ERROR: tapisIO.gatherRepertoireMetadataForProject, cannot collect data_processing: '
                                          + rep['data_processing'][j]['vdjserver_uuid'] + ' for repertoire: ' + rep['repertoire_id']);
                        }
                        if (!keep_uuids) delete dp['vdjserver'];
                        else {
                            if (! dp['vdjserver']) dp['vdjserver'] = {};
                            dp['vdjserver']['vdjserver_uuid'] = rep['data_processing'][j]['vdjserver_uuid'];
                        }
                        dps.push(dp);
                    }
                }
                if (dps.length == 0) {
                    rep['data_processing'] = [ dpschema.template() ];
                } else rep['data_processing'] = dps;
            }

            return repertoireMetadata;
        });
};

//
// Exporting is fairly simple as we just need to collect all the normalized objects
// and put into the denormalized AIRR metadata format. We already have a function that
// does that, so just call it and return the result.
//
ProjectController.exportMetadata = async function(request, response) {
    var context = 'ProjectController.exportMetadata';
    var projectUuid = request.params.project_uuid;
    var username = request['user']['username'];
    var msg = null;

    config.log.info(context, 'start, project: ' + projectUuid + ' by user: ' + username);

    // gather the repertoire objects
//    var repertoireMetadata = await tapisIO.gatherRepertoireMetadataForProject(projectUuid, true)
    var repertoireMetadata = await ProjectController.gatherRepertoireMetadataForProject(username, projectUuid, true)
        .catch(function(error) {
            msg = config.log.error(context, 'tapisIO.gatherRepertoireMetadataForProject, error: ' + error);
        });
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    config.log.info(context, 'gathered ' + repertoireMetadata.length + ' repertoire metadata for project: ' + projectUuid);

    // gather the repertoire group objects
    var groupMetadata = await tapisIO.queryMetadataForProject(projectUuid, 'repertoire_group')
        .catch(function(error) {
            msg = config.log.error(context, 'tapisIO.queryMetadataForProject, error: ' + error);
        });
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }
    if (groupMetadata.length == 0) groupMetadata = null;
    var groups = null;
    if (groupMetadata) {
        groups = [];
        for (let i in groupMetadata) {
            let obj = groupMetadata[i]['value'];
            if (!obj['repertoire_group_id']) obj['repertoire_group_id'] = groupMetadata[i]['uuid'];
            groups.push(obj);
        }
    }

    if (groups) config.log.info(context, 'gathered ' + groups.length + ' repertoire groups for project: ' + projectUuid);

    // save in file
    var data = {};
    data['Info'] = airr.get_info();
    data['Repertoire'] = repertoireMetadata;
    if (groups) data['RepertoireGroup'] = groups;
    var buffer = Buffer.from(JSON.stringify(data, null, 2));
    await tapisIO.uploadFileToProjectTempDirectory(projectUuid, 'repertoires.airr.json', buffer)
        .catch(function(error) {
            msg = config.log.error(context, 'tapisIO.uploadFileToProjectTempDirectory, error: ' + error);
        });
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    config.log.info(context, 'Successfully exported metadata to repertoires.airr.json');
    apiResponseController.sendSuccess({ file: 'repertoires.airr.json' }, response);
};

//
// Import/Export metadata tables such as subject, sample, data_processing, etc
//

ProjectController.importTable = async function(request, response) {
    var context = 'ProjectController.importTable';
    var projectUuid = request.params.project_uuid;
    var username = request['user']['username'];
    var tableName = request.params.table_name;
    var filename = request.body.filename;
    var op = request.body.operation;
    var msg = null;

    config.log.info(context, 'start, project: ' + projectUuid + ' file: ' + filename + ' table: ' + tableName + ' operation: ' + op);

    // TODO: check size of file, error if too big

    // get metadata to import
    var fileData = await tapisIO.getProjectFileContents(projectUuid, filename)
        .catch(function(error) {
            msg = config.log.error(context, 'tapisIO.getProjectFileContents, error: ' + error);
        });
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    fileData = fileData.trim();
    var data = d3.tsvParse(fileData);
    config.log.info(context, 'import file has ' + data.length + ' rows.');
    //console.log(data);

    if (data.length > 1000) {
        msg = config.log.error(context, 'Data file exceeds 1000 records! Use force parameter or import smaller files.');
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 400, response);
    }

    // used to determine if an array entry flattened as columns has any data
    var checkFlatArray = function(name, row, idx, cols) {
        let hasData = false;
        for (let i in cols) {
            let col_name = name + '.' + idx + '.' + cols[i];
            if (row[col_name] == null) continue;
            if (row[col_name] == '') continue;
            hasData = true;
            break;
        }
        return hasData;
    }

    // manually convert text to ontology for some fields
    var manualTranslation = function(field, value) {
        if (value == '') return value;
        if (value == null) return null;
        if (value == undefined) return null;
        switch (field) {
            case 'species':
            case 'cell_species':
                switch (value.toLowerCase()) {
                    case 'human':
                    case 'h':
                    case 'homo':
                    case 'homo sapiens':
                        return 'NCBITAXON:9606';
                    case 'mouse':
                    case 'm':
                    case 'mice':
                    case 'mus':
                    case 'mus musculus':
                        return 'NCBITAXON:10088';
                    case 'monkey':
                    case 'macaque':
                    case 'macaca mulatta':
                        return 'NCBITAXON:9544';
                    case 'vicugna pacos huacaya':
                        return 'NCBITAXON:273913';
                    default:
                        return value.toUpperCase();
                }
            case 'age_unit':
            case 'collection_time_point_relative_unit':
                switch(value.toLowerCase()) {
                    case 'h':
                    case 'hr':
                    case 'hrs':
                    case 'hour':
                    case 'hours':
                    case 'hour(s)':
                        return 'UO:0000032';
                    case 'd':
                    case 'day':
                    case 'days':
                    case 'day(s)':
                    case 'dy':
                        return 'UO:0000033';
                    case 'w':
                    case 'week':
                    case 'weeks':
                    case 'week(s)':
                    case 'wk':
                        return 'UO:0000034';
                    case 'm':
                    case 'mth':
                    case 'mths':
                    case 'mnth':
                    case 'month':
                    case 'months':
                    case 'month(s)':
                        return 'UO:0000035';
                    case 'y':
                    case 'yr':
                    case 'yrs':
                    case 'year':
                    case 'years':
                    case 'year(s)':
                        return 'UO:0000036';
                    default:
                        return value;
                }
            case 'template_amount_unit':
                switch(value.toLowerCase()) {
                    case 'p':
                    case 'pg':
                    case 'picogram':
                    case 'picograms':
                    case 'picogram(s)':
                        return 'UO:0000025';
                    case 'n':
                    case 'ng':
                    case 'nanogram':
                    case 'nanograms':
                    case 'nanogram(s)':
                        return 'UO:0000024';
                    case 'mcg':
                    case 'ug':
                    case 'microgram':
                    case 'micrograms':
                    case 'microgram(s)':
                        return 'UO:0000023';
                    case 'mg':
                    case 'milligram':
                    case 'milligrams':
                    case 'milligram(s)':
                        return 'UO:0000022';
                    case 'g':
                    case 'gram':
                    case 'grams':
                    case 'gram(s)':
                        return 'UO:0000021';
                    case 'kg':
                    case 'kilogram':
                    case 'kilograms':
                    case 'kilogram(s)':
                        return 'UO:0000009';
                    default:
                        return value;
                }
            case 'sex':
                switch(value.toLowerCase()) {
                    case 'm':
                        return 'male';
                    case 'f':
                        return 'female';
                    default:
                        return value.toLowerCase();
                }
        }
        return value;
    }


    var validation_errors = [];
    var ontology_errors = [];
    var curie_cache = {};

    // convert to object form
    if (tableName == 'subject') {
        // determine max number of diagnosis entries from column names
        let max_diagnosis = 0;
        for (let i = 0; i < data.columns.length; ++i) {
            let fields = data.columns[i].split('.');
            if (fields.length < 3) continue;
            if (fields[0] != 'diagnosis') continue;
            let idx = parseInt(fields[1]);
            if (idx > max_diagnosis) max_diagnosis = idx;
        }
        config.log.info(context, 'max_diagnosis: ' + max_diagnosis);

        // TODO: no support for custom fields beyond the schema

        // simple fields
        let subject_columns = [];
        let airr_schema = new airr.SchemaDefinition('Subject');
        let schema = new vdj_schema.SchemaDefinition('Subject');
        for (let i in schema.properties) {
            if (schema.type(i) == 'array') continue;
            if ((schema.type(i) == 'object') && (! schema.is_ontology(i))) continue;
            if (data.columns.indexOf(i) < 0) continue;
            subject_columns.push(i);
        }
        let diagnosis_columns = [];
        let diagnosisSchema = new airr.SchemaDefinition('Diagnosis');
        for (let i in diagnosisSchema.properties) {
            if (diagnosisSchema.type(i) == 'array') continue;
            if ((diagnosisSchema.type(i) == 'object') && (! diagnosisSchema.is_ontology(i))) continue;
            let col_name = 'diagnosis.0.' + i;
            if (data.columns.indexOf(col_name) < 0) continue;
            diagnosis_columns.push(i);
        }

        // take values from import row and stick into appropriate fields in given subject object
        var assign_subject_values = async function(i, dataRow, subject) {
            for (let j in subject_columns) {
                let data_value = manualTranslation(subject_columns[j], dataRow[subject_columns[j]]);
                if (schema.is_ontology(subject_columns[j])) {
                    if (data_value != '') {
                        if (curie_cache[data_value]) subject[subject_columns[j]] = curie_cache[data_value];
                        else {
                            let term_url = airr_schema.resolve_curie(subject_columns[j], data_value);
                            if (!term_url) ontology_errors.push({ message: 'row ' + i + ', subject ontology field ' + subject_columns[j] + ', could not be resolved.'});
                            else {
                                let requestSettings = {
                                    url: term_url,
                                    method: 'GET',
                                    headers: {
                                        'Accept': 'application/json'
                                    }
                                };
                                let term = await tapisIO.sendRequest(requestSettings)
                                    .catch(function(error) {
                                        config.log.error(context, 'row ' + i + ', subject ontology field ' + subject_columns[j] + ', could not be resolved. Error: ' + error);
                                        ontology_errors.push({ message: 'row ' + i + ', subject ontology field ' + subject_columns[j] + ', could not be resolved. Error: ' + error});
                                    });
                                if (term && term['_embedded'] && term['_embedded']['terms'] && term['_embedded']['terms'][0] && term['_embedded']['terms'][0]['label']) {
                                    subject[subject_columns[j]] = { id: data_value, label: term['_embedded']['terms'][0]['label'] };
                                    curie_cache[data_value] = subject[subject_columns[j]];
                                }
                            }
                        }
                    }
                } else
                    subject[subject_columns[j]] = schema.map_value({header: subject_columns[j], value: data_value});
            }
            //console.log(JSON.stringify(subject));

            // at least 1 diagnosis, add more if data
            for (let idx = 0; idx <= max_diagnosis; ++idx) {
                let hasData = checkFlatArray('diagnosis', dataRow, idx, diagnosis_columns);
                if (!hasData) continue;

                let diag;
                if (!subject['diagnosis']) subject['diagnosis'] = [];
                if (idx >= subject['diagnosis'].length) {
                    diag = diagnosisSchema.template();
                    subject['diagnosis'].push(diag);
                } else diag = subject['diagnosis'][idx];

                for (let j in diagnosis_columns) {
                    let col_name = 'diagnosis.' + idx + '.' + diagnosis_columns[j];
                    if (diagnosisSchema.is_ontology(diagnosis_columns[j])) {
                        if (dataRow[col_name] != '') {
                            if (curie_cache[dataRow[col_name]]) diag[diagnosis_columns[j]] = curie_cache[dataRow[col_name]];
                            else {
                                let term_url = diagnosisSchema.resolve_curie(diagnosis_columns[j], dataRow[col_name]);
                                if (!term_url) ontology_errors.push({ message: 'row ' + i + ', diagnosis ontology field ' + diagnosis_columns[j] + ', could not be resolved.'});
                                else {
                                    let requestSettings = {
                                        url: term_url,
                                        method: 'GET',
                                        headers: {
                                            'Accept': 'application/json'
                                        }
                                    };
                                    let term = await tapisIO.sendRequest(requestSettings)
                                        .catch(function(error) {
                                            config.log.error(context, 'row ' + i + ', diagnosis ontology field ' + diagnosis_columns[j] + ', could not be resolved. Error: ' + error);
                                            ontology_errors.push({ message: 'row ' + i + ', diagnosis ontology field ' + diagnosis_columns[j] + ', could not be resolved. Error: ' + error});
                                        });
                                    if (term && term['_embedded'] && term['_embedded']['terms'] && term['_embedded']['terms'][0] && term['_embedded']['terms'][0]['label']) {
                                        diag[diagnosis_columns[j]] = { id: dataRow[col_name], label: term['_embedded']['terms'][0]['label'] };
                                        curie_cache[dataRow[col_name]] = diag[diagnosis_columns[j]];
                                    }
                                }
                            }
                        }
                    } else
                        diag[diagnosis_columns[j]] = diagnosisSchema.map_value({header: diagnosis_columns[j], value: dataRow[col_name]});
                }
            }
        }

        let new_subjects;
        if (op == 'replace') {
            // delete and replace
            new_subjects = [];
            for (let i = 0; i < data.length; ++i) {
                let dataRow = data[i];
                let subject = schema.template();
                // TODO: currently do not support genotype
                subject['genotype'] = null;
                //console.log(JSON.stringify(subject));
                new_subjects.push(subject);

                // assign subject values
                await assign_subject_values(i, dataRow, subject);

                //console.log(JSON.stringify(subject));
            }

            // validate
            for (let i in new_subjects) {
                let error = schema.validate_object(new_subjects[i]);
                if (error) validation_errors.push({ message: 'row ' + i + ', validation error', validation_error: error });
            }

            // TODO: we are missing VDJServer specific validation

            // abort if any errors
            if (ontology_errors.length > 0) validation_errors.concat(ontology_errors);
            if (validation_errors.length > 0) {
                config.log.error(context, 'import table has validation errors.');
                return apiResponseController.sendError(validation_errors, 400, response);
            }

            if (new_subjects.length == 0) {
                msg = config.log.error(context, 'import table has no entries.');
                return apiResponseController.sendError(msg, 400, response);
            }

            // no errors so delete existing metadata
            config.log.info(context, 'delete existing subject entries.');
            var resp = await tapisIO.deleteAllProjectMetadataForName(projectUuid, tableName)
                .catch(function(error) {
                    msg = config.log.error(context, 'tapisIO.deleteAllProjectMetadataForName, error: ' + error);
                });
            if (msg) {
                webhookIO.postToSlack(msg);
                return apiResponseController.sendError(msg, 500, response);
            }
            config.log.info(context, 'deleted ' + resp + ' subject entries.');

            // insert the subjects
            for (let i in new_subjects) {
                await tapisIO.createMetadataForProject(projectUuid, tableName, { value: new_subjects[i] })
                    .catch(function(error) {
                        msg = config.log.error(context, 'tapisIO.createMetadataForProject, error: ' + error);
                    });
                if (msg) {
                    webhookIO.postToSlack(msg);
                    return apiResponseController.sendError(msg, 500, response);
                }
            }
            config.log.info(context, 'inserted ' + new_subjects.length + ' subject entries');

            // TODO: would be nice to re-assign the subjects in the repertoires

        } else {
            // merge/append
            let subjectMetadata = await tapisIO.queryMetadataForProject(projectUuid, tableName)
                .catch(function(error) {
                    msg = config.log.error(context, 'tapisIO.queryMetadataForProject, error: ' + error);
                });
            if (msg) {
                webhookIO.postToSlack(msg);
                return apiResponseController.sendError(msg, 500, response);
            }
            let subjects_by_id = {};
            let subjects_by_uuid = {};
            for (let i in subjectMetadata) {
                subjects_by_id[subjectMetadata[i]['value']['subject_id']] = subjectMetadata[i];
                subjects_by_uuid[subjectMetadata[i]['uuid']] = subjectMetadata[i];
            }

            let new_subjects = [];
            let updated_subjects = [];
            for (let i = 0; i < data.length; ++i) {
                let dataRow = data[i];

                if (dataRow['vdjserver_uuid']) {
                    // find with vdjserver uuid?
                    if (subjects_by_uuid[dataRow['vdjserver_uuid']]) {
                        let subject = subjects_by_uuid[dataRow['vdjserver_uuid']];
                        // assign subject values
                        await assign_subject_values(i, dataRow, subject['value']);
                        updated_subjects.push(subject);
                    } else {
                        validation_errors.push({ message: 'row ' + i + ', validation error', validation_error: 'unknown VDJServer uuid' });
                    }
                } else if (dataRow['subject_id']) {
                    // find with subject ID?
                    if (subjects_by_id[dataRow['subject_id']]) {
                        let subject = subjects_by_id[dataRow['subject_id']];
                        // assign subject values
                        await assign_subject_values(i, dataRow, subject['value']);
                        updated_subjects.push(subject);
                    } else {
                        // new subject
                        let subject = schema.template();
                        // TODO: currently do not support genotype
                        subject['genotype'] = null;
                        new_subjects.push(subject);

                        // assign subject values
                        await assign_subject_values(i, dataRow, subject);
                    }
                }
            }

            // validate
            for (let i in new_subjects) {
                let error = schema.validate_object(new_subjects[i]);
                if (error) validation_errors.push({ message: 'row ' + i + ', validation error', validation_error: error });
            }
            for (let i in updated_subjects) {
                let error = schema.validate_object(updated_subjects[i]['value']);
                if (error) validation_errors.push({ message: 'row ' + i + ', validation error', validation_error: error });
            }

            // TODO: we are missing VDJServer specific validation

            // abort if any errors
            if (ontology_errors.length > 0) validation_errors.concat(ontology_errors);
            if (validation_errors.length > 0) {
                config.log.error(context, 'import table has validation errors.');
                return apiResponseController.sendError(validation_errors, 400, response);
            }

            // update the existing subjects
            for (let i in updated_subjects) {
                await tapisIO.updateMetadataForProject(projectUuid, updated_subjects[i]['uuid'], updated_subjects[i])
                    .catch(function(error) {
                        msg = config.log.error(context, 'tapisIO.createMetadataForProject, error: ' + error);
                    });
                if (msg) {
                    webhookIO.postToSlack(msg);
                    return apiResponseController.sendError(msg, 500, response);
                }
            }
            config.log.info(context, 'updated ' + updated_subjects.length + ' subject entries');

            // insert the new subjects
            for (let i in new_subjects) {
                await tapisIO.createMetadataForProject(projectUuid, tableName, { value: new_subjects[i] })
                    .catch(function(error) {
                        msg = config.log.error(context, 'tapisIO.createMetadataForProject, error: ' + error);
                    });
                if (msg) {
                    webhookIO.postToSlack(msg);
                    return apiResponseController.sendError(msg, 500, response);
                }
            }
            config.log.info(context, 'inserted ' + new_subjects.length + ' subject entries');

            //console.log(JSON.stringify(new_subjects, null, 2));
            //console.log(JSON.stringify(updated_subjects, null, 2));

        }

    } else if (tableName == 'sample_processing') {
        // get the project metadata
        let projectMetadata = await tapisIO.getProjectMetadata(username, projectUuid)
            .catch(function(error) {
                msg = config.log.error(context, 'tapisIO.getProjectMetadata, error: ' + error);
            });
        if (msg) {
            webhookIO.postToSlack(msg);
            return apiResponseController.sendError(msg, 500, response);
        }

        // get current subjects
        let subjectMetadata = await tapisIO.queryMetadataForProject(projectUuid, 'subject')
            .catch(function(error) {
                msg = config.log.error(context, 'tapisIO.queryMetadataForProject, error: ' + error);
            });
        if (msg) {
            webhookIO.postToSlack(msg);
            return apiResponseController.sendError(msg, 500, response);
        }
        let current_subjects = {};
        for (let i in subjectMetadata) {
            current_subjects[subjectMetadata[i]['value']['subject_id']] = subjectMetadata[i];
        }

        // determine max number of pcr target entries from column names
        let max_pcr = 0;
        for (let i = 0; i < data.columns.length; ++i) {
            let fields = data.columns[i].split('.');
            if (fields.length < 3) continue;
            if (fields[0] != 'pcr_target') continue;
            let idx = parseInt(fields[1]);
            if (idx > max_pcr) max_pcr = idx;
        }
        config.log.info(context, 'max_pcr: ' + max_pcr);

        // TODO: no support for custom fields beyond the schema

        // simple fields
        let sample_columns = [];
        let airr_schema = new airr.SchemaDefinition('SampleProcessing');
        let schema = new vdj_schema.SchemaDefinition('SampleProcessing');
        for (let i in schema.properties) {
            if (i == 'sample_processing_id') continue; // internal id
            if (schema.type(i) == 'array') continue;
            if ((schema.type(i) == 'object') && (! schema.is_ontology(i))) continue;
            if (data.columns.indexOf(i) < 0) continue;
            sample_columns.push(i);
        }
        let pcr_columns = [];
        let pcrSchema = new airr.SchemaDefinition('PCRTarget');
        for (let i in pcrSchema.properties) {
            if (pcrSchema.type(i) == 'array') continue;
            if ((pcrSchema.type(i) == 'object') && (! pcrSchema.is_ontology(i))) continue;
            let col_name = 'pcr_target.0.' + i;
            if (data.columns.indexOf(col_name) < 0) continue;
            pcr_columns.push(i);
        }
        var sd_columns = [];
        var sdSchema = new airr.SchemaDefinition('SequencingData');
        for (let i in sdSchema.properties) {
            if (schema.type(i) == 'array') continue;
            if ((schema.type(i) == 'object') && (! schema.is_ontology(i))) continue;
            let col_name = 'sequencing_files.' + i;
            if (data.columns.indexOf(col_name) < 0) continue;
            sd_columns.push(i);
        }

        // standard import is one repertoire per sample processing row
        // multiple samples per repertoire should be multiple rows with same repertoire_id

        let airr_rep_schema = new airr.SchemaDefinition('Repertoire');
        let rep_schema = new vdj_schema.SchemaDefinition('Repertoire');

        // take values from import row and stick into appropriate fields in given sample object
        var assign_sample_values = async function(i, dataRow, sample) {
            for (let j in sample_columns) {
                let data_value = manualTranslation(sample_columns[j], dataRow[sample_columns[j]]);
                if (schema.is_ontology(sample_columns[j])) {
                    if (data_value != '') {
                        if (curie_cache[data_value]) sample[sample_columns[j]] = curie_cache[data_value];
                        else {
                            let term_url = airr_schema.resolve_curie(sample_columns[j], data_value);
                            if (!term_url) ontology_errors.push({ message: 'row ' + i + ', sample ontology field ' + sample_columns[j] + ', could not be resolved.'});
                            else {
                                let requestSettings = {
                                    url: term_url,
                                    method: 'GET',
                                    headers: {
                                        'Accept': 'application/json'
                                    }
                                };
                                let term = await tapisIO.sendRequest(requestSettings)
                                    .catch(function(error) {
                                        config.log.error(context, 'row ' + i + ', sample ontology field ' + sample_columns[j] + ', could not be resolved. Error: ' + error);
                                        ontology_errors.push({ message: 'row ' + i + ', sample ontology field ' + sample_columns[j] + ', could not be resolved. Error: ' + error});
                                    });
                                if (term && term['_embedded'] && term['_embedded']['terms'] && term['_embedded']['terms'][0] && term['_embedded']['terms'][0]['label']) {
                                    sample[sample_columns[j]] = { id: data_value, label: term['_embedded']['terms'][0]['label'] };
                                    curie_cache[data_value] = sample[sample_columns[j]];
                                }
                            }
                        }
                    }
                } else
                    sample[sample_columns[j]] = schema.map_value({header: sample_columns[j], value: data_value});
            }

            // assign sequencing files values, no ontology fields
            for (let j in sd_columns) {
                let col_name = 'sequencing_files.' + sd_columns[j];
                sample['sequencing_files'][sd_columns[j]] = sdSchema.map_value({header: sd_columns[j], value: dataRow[col_name]});
            }

            // at least 1 pcr target, add more if data, no ontology fields
            for (let idx = 0; idx <= max_pcr; ++idx) {
                let hasData = checkFlatArray('pcr_target', dataRow, idx, pcr_columns);
                if (!hasData) continue;
                let pcr = pcrSchema.template();
                if (idx == 0) {
                    sample['pcr_target'] = [ pcr ];
                } else {
                    sample['pcr_target'].push(pcr);
                }
                for (let j in pcr_columns) {
                    let col_name = 'pcr_target.' + idx + '.' + pcr_columns[j];
                    pcr[pcr_columns[j]] = pcrSchema.map_value({header: pcr_columns[j], value: dataRow[col_name]});
                }
            }
        }

        let match_repertoires = {};
        let new_repertoires = [];
        let new_samples = [];
        let updated_repertoires = [];
        let updated_samples = [];
        if (op == 'replace') {
            // delete and replace
            for (let i = 0; i < data.length; ++i) {
                let dataRow = data[i];

                // repertoire entry
                let rep = null;
                if (dataRow['repertoire_id'] && dataRow['repertoire_id'] != '') {
                    rep = match_repertoires[dataRow['repertoire_id']];
                    if (!rep) {
                        rep = rep_schema.template();
                        rep['sample'] = [];
                        match_repertoires[dataRow['repertoire_id']] = rep;
                        new_repertoires.push(rep);
                    }
                } else {
                    rep = rep_schema.template();
                    rep['sample'] = [];
                    new_repertoires.push(rep);
                }
                rep['study']['vdjserver_uuid'] = projectUuid;

                // assign subject
                if (dataRow['subject_id'] && dataRow['subject_id'] != '') {
                    let s = current_subjects[dataRow['subject_id']];
                    if (!s) validation_errors.push({ message: 'row ' + i + ', cannot find existing subject with subject_id: ' + dataRow['subject_id'] });
                    else rep['subject']['vdjserver_uuid'] = s['uuid'];
                } else validation_errors.push({ message: 'row ' + i + ', missing subject_id' });

                let sample = schema.template();
                new_samples.push(sample);
                rep['sample'].push(i);

                // assign sample values
                await assign_sample_values(i, dataRow, sample);
            }

            // validate
            for (let i in new_samples) {
                let error = schema.validate_object(new_samples[i]);
                if (error) validation_errors.push({ message: 'row ' + i + ', validation error', validation_error: error });
            }

            // TODO: we are missing VDJServer specific validation

            // abort if any errors
            if (ontology_errors.length > 0) validation_errors.concat(ontology_errors);
            if (validation_errors.length > 0) {
                config.log.error(context, 'import table has validation errors.');
                return apiResponseController.sendError(validation_errors, 400, response);
            }

            if (new_samples.length == 0) {
                msg = config.log.error(context, 'import table has no entries.');
                return apiResponseController.sendError(msg, 400, response);
            }

            // no errors so delete existing sample and repertoire metadata
            config.log.info(context, 'delete existing sample entries.');
            var resp = await tapisIO.deleteAllProjectMetadataForName(projectUuid, tableName)
                .catch(function(error) {
                    msg = config.log.error(context, 'tapisIO.deleteAllProjectMetadataForName, error: ' + error);
                });
            if (msg) {
                webhookIO.postToSlack(msg);
                return apiResponseController.sendError(msg, 500, response);
            }
            config.log.info(context, 'deleted ' + resp + ' sample entries.');

            config.log.info(context, 'delete existing repertoire entries.');
            var resp = await tapisIO.deleteAllProjectMetadataForName(projectUuid, 'repertoire')
                .catch(function(error) {
                    msg = config.log.error(context, 'tapisIO.deleteAllProjectMetadataForName, error: ' + error);
                });
            if (msg) {
                webhookIO.postToSlack(msg);
                return apiResponseController.sendError(msg, 500, response);
            }
            config.log.info(context, 'deleted ' + resp + ' repertoire entries.');

            // insert the samples
            let created_samples = [];
            for (let i in new_samples) {
                let cs = await tapisIO.createMetadataForProject(projectUuid, tableName, { value: new_samples[i] }, 'sample_processing_id')
                    .catch(function(error) {
                        msg = config.log.error(context, 'tapisIO.createMetadataForProject, error: ' + error);
                    });
                if (msg) {
                    webhookIO.postToSlack(msg);
                    return apiResponseController.sendError(msg, 500, response);
                }
                created_samples.push(cs);
            }
            config.log.info(context, 'inserted ' + new_samples.length + ' sample entries');

            // assign sample uuids to repertoires, we rely upon the index number
            for (let i in new_repertoires) {
                let s = [];
                for (let j in new_repertoires[i]['sample']) {
                    s.push({ vdjserver_uuid: created_samples[new_repertoires[i]['sample'][j]].uuid });
                }
                new_repertoires[i]['sample'] = s;
            }
            //console.log(JSON.stringify(new_repertoires, null, 2));

            // insert the repertoires
            for (let i in new_repertoires) {
                let cs = await tapisIO.createMetadataForProject(projectUuid, 'repertoire', { value: new_repertoires[i] })
                    .catch(function(error) {
                        msg = config.log.error(context, 'tapisIO.createMetadataForProject, error: ' + error);
                    });
                if (msg) {
                    webhookIO.postToSlack(msg);
                    return apiResponseController.sendError(msg, 500, response);
                }
            }
            config.log.info(context, 'inserted ' + new_repertoires.length + ' repertoire entries');

        } else {
            // merge/append
            let sampleMetadata = await tapisIO.queryMetadataForProject(projectUuid, tableName)
                .catch(function(error) {
                    msg = config.log.error(context, 'tapisIO.queryMetadataForProject, error: ' + error);
                });
            if (msg) {
                webhookIO.postToSlack(msg);
                return apiResponseController.sendError(msg, 500, response);
            }
            let samples_by_uuid = {};
            for (let i in sampleMetadata) {
                samples_by_uuid[sampleMetadata[i]['uuid']] = sampleMetadata[i];
            }
            config.log.info(context, sampleMetadata.length + ' existing sample_processing records.');

            let repMetadata = await tapisIO.queryMetadataForProject(projectUuid, 'repertoire')
                .catch(function(error) {
                    msg = config.log.error(context, 'tapisIO.queryMetadataForProject, error: ' + error);
                });
            if (msg) {
                webhookIO.postToSlack(msg);
                return apiResponseController.sendError(msg, 500, response);
            }
            let reps_by_uuid = {};
            for (let i in repMetadata) {
                reps_by_uuid[repMetadata[i]['uuid']] = repMetadata[i];
            }
            config.log.info(context, repMetadata.length + ' existing repertoire records.');

            // if repertoire_id is empty then new repertoire
            // else verify existing repertoire and update
            // multiple samples per repertoire should be multiple rows with same repertoire_id
            //    if sample_processing_id is empty the new sample record
            //    else verify existing sample record and update

            for (let i = 0; i < data.length; ++i) {
                let dataRow = data[i];

                // repertoire entry
                let rep = null;
                if (dataRow['repertoire_id']) {
                    // existing repertoire?
                    rep = reps_by_uuid[dataRow['repertoire_id']];
                    if (!rep) {
                        // fake repertoire_id to group samples?
                        rep = match_repertoires[dataRow['repertoire_id']];
                        if (!rep) {
                            rep = rep_schema.template();
                            rep['sample'] = [];
                            match_repertoires[dataRow['repertoire_id']] = rep;
                            new_repertoires.push(rep);
                            rep['study']['vdjserver_uuid'] = projectUuid;
                        }
                    } else {
                        updated_repertoires.push(rep);
                        rep = rep['value'];
                    }
                } else {
                    rep = rep_schema.template();
                    rep['sample'] = [];
                    new_repertoires.push(rep);
                    rep['study']['vdjserver_uuid'] = projectUuid;
                }

                // assign subject
                if (dataRow['subject_id']) {
                    let s = current_subjects[dataRow['subject_id']];
                    if (!s) validation_errors.push({ message: 'row ' + i + ', cannot find existing subject with subject_id: ' + dataRow['subject_id'] });
                    else rep['subject']['vdjserver_uuid'] = s['uuid'];
                }

                // existing sample?
                let sample = null;
                if (dataRow['sample_processing_id']) {
                    sample = samples_by_uuid[dataRow['sample_processing_id']];
                    if (!sample) validation_errors.push({ message: 'row ' + i + ', cannot find existing sample processing record with sample_processing_id: ' + dataRow['sample_processing_id'] });
                    else {
                        let found = false;
                        for (let j in rep['sample']) {
                            if (rep['sample'][j]['vdjserver_uuid'] == dataRow['sample_processing_id']) {
                                found = true;
                                break;
                            }
                        }
                        if (!found) validation_errors.push({ message: 'row ' + i + ', cannot find existing sample processing record with sample_processing_id: ' + dataRow['sample_processing_id'] + ' in repertoire: ' + rep['uuid']});
                        else {
                            updated_samples.push(sample);
                            // assign sample values
                            await assign_sample_values(i, dataRow, sample['value']);
                        }
                    }
                } else {
                    let sample = schema.template();
                    new_samples.push(sample);
                    rep['sample'].push(sample);
                    // assign sample values
                    await assign_sample_values(i, dataRow, sample);
                }
            }

            //console.log(JSON.stringify(new_repertoires, null, 2));
            //console.log(JSON.stringify(new_samples, null, 2));
            //console.log(JSON.stringify(updated_repertoires, null, 2));
            //console.log(JSON.stringify(updated_samples, null, 2));

            // validate
            for (let i in new_samples) {
                let error = schema.validate_object(new_samples[i]);
                if (error) validation_errors.push({ message: 'row ' + i + ', validation error', validation_error: error });
            }
            for (let i in updated_samples) {
                let error = schema.validate_object(updated_samples[i]['value']);
                if (error) validation_errors.push({ message: 'row ' + i + ', validation error', validation_error: error });
            }

            // TODO: we are missing VDJServer specific validation

            // abort if any errors
            if (ontology_errors.length > 0) validation_errors.concat(ontology_errors);
            if (validation_errors.length > 0) {
                config.log.error(context, 'import table has validation errors.');
                return apiResponseController.sendError(validation_errors, 400, response);
            }

            // update existing samples first
            for (let i in updated_samples) {
                await tapisIO.updateMetadataForProject(projectUuid, updated_samples[i]['uuid'], updated_samples[i])
                    .catch(function(error) {
                        msg = config.log.error(context, 'tapisIO.updateMetadataForProject, error: ' + error);
                    });
                if (msg) {
                    webhookIO.postToSlack(msg);
                    return apiResponseController.sendError(msg, 500, response);
                }
            }
            config.log.info(context, 'updated ' + updated_samples.length + ' sample entries');

            // for updated repertoires, need to iterate and create any new samples
            // then update the repertoire with the sample uuid
            for (let i in updated_repertoires) {
                for (let j in updated_repertoires[i]['value']['sample']) {
                    if (! updated_repertoires[i]['value']['sample'][j]['vdjserver_uuid']) {
                        // new sample entry
                        //console.log(updated_repertoires[i]['value']['sample'][j]);
                        let cs = await tapisIO.createMetadataForProject(projectUuid, tableName, { value: updated_repertoires[i]['value']['sample'][j] })
                            .catch(function(error) {
                                msg = config.log.error(context, 'tapisIO.createMetadataForProject, error: ' + error);
                            });
                        if (msg) {
                            webhookIO.postToSlack(msg);
                            return apiResponseController.sendError(msg, 500, response);
                        }
                        updated_repertoires[i]['value']['sample'][j] = { vdjserver_uuid: cs['uuid'] };
                    }
                }

                //console.log(JSON.stringify(updated_repertoires[i], null, 2));

                await tapisIO.updateMetadataForProject(projectUuid, updated_repertoires[i]['uuid'], updated_repertoires[i])
                    .catch(function(error) {
                        msg = config.log.error(context, 'tapisIO.updateMetadataForProject, error: ' + error);
                    });
                if (msg) {
                    webhookIO.postToSlack(msg);
                    return apiResponseController.sendError(msg, 500, response);
                }
            }
            config.log.info(context, 'updated ' + updated_repertoires.length + ' repertoire entries');

            // create new repertoires and samples
            for (let i in new_repertoires) {
                for (let j in new_repertoires[i]['sample']) {
                    if (! new_repertoires[i]['sample'][j]['vdjserver_uuid']) {
                        // new sample entry
                        let cs = await tapisIO.createMetadataForProject(projectUuid, tableName, { value: new_repertoires[i]['sample'][j] })
                            .catch(function(error) {
                                msg = config.log.error(context, 'tapisIO.createMetadataForProject, error: ' + error);
                            });
                        if (msg) {
                            webhookIO.postToSlack(msg);
                            return apiResponseController.sendError(msg, 500, response);
                        }
                        new_repertoires[i]['sample'][j] = { vdjserver_uuid: cs['uuid'] };
                    }
                }

                // create new repertoire
                await tapisIO.createMetadataForProject(projectUuid, 'repertoire', { value: new_repertoires[i] })
                    .catch(function(error) {
                        msg = config.log.error(context, 'tapisIO.createMetadataForProject, error: ' + error);
                    });
                if (msg) {
                    webhookIO.postToSlack(msg);
                    return apiResponseController.sendError(msg, 500, response);
                }
            }
            config.log.info(context, 'updated ' + new_repertoires.length + ' new repertoire entries');
        }
    }

    config.log.info(context, 'Successfully imported table');
    apiResponseController.sendSuccess('Successfully imported table', response);
};

ProjectController.exportTable = async function(request, response) {
    var context = 'ProjectController.exportTable';
    var projectUuid = request.params.project_uuid;
    var tableName = request.params.table_name;
    var username = request['user']['username'];
    var msg = null;

    config.log.info(context, 'start, project: ' + projectUuid + ' table: ' + tableName + ' by user: ' + username);

    var metadataList = await tapisIO.queryMetadataForProject(projectUuid, tableName)
        .catch(function(error) {
            msg = config.log.error(context, 'tapisIO.queryMetadataForProject, error: ' + error);
        });
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    function sanitizeTSVCell(value) {
      if (typeof value !== 'string') {
        return value ?? '';
      }
      return value.replace(/\p{Cc}+/gu, ' ').trim();
    }

    var tsvData = '';
    if (tableName == 'subject') {
        // determine columns to be exported from the schema
        var columns = [ 'vdjserver_uuid' ];

        var schema = new vdj_schema.SchemaDefinition('Subject');
        var subject_columns = [ 'vdjserver_uuid' ];
        for (let i in schema.properties) {
            if (schema.type(i) == 'array') continue;
            if ((schema.type(i) == 'object') && (! schema.is_ontology(i))) continue;
            columns.push(i);
            subject_columns.push(i);
        }

        var diagnosisSchema = new airr.SchemaDefinition('Diagnosis');
        var diagnosis_columns = [ ];
        for (let i in diagnosisSchema.properties) {
            if (schema.type(i) == 'array') continue;
            if ((schema.type(i) == 'object') && (! schema.is_ontology(i))) continue;
            diagnosis_columns.push(i);
        }

        // determine max diagnosis entries
        let max_diag = 1;
        for (let i = 0; i < metadataList.length; ++i) {
            let value = metadataList[i].value;
            if (value['diagnosis'] && value['diagnosis'].length > max_diag)
                max_diag = value['diagnosis'].length;
        }
        for (let j = 0; j < max_diag; ++j) {
            for (let i in diagnosis_columns) columns.push('diagnosis.' + j + '.' + diagnosis_columns[i]);
        }

        // header
        tsvData = columns.join('\t') + '\n';

        // convert to TSV format
        for (var i = 0; i < metadataList.length; ++i) {
            var value = metadataList[i].value;
            //console.log("INSIDE SUBJECT EXPORT");
            //console.log(value);
            // subject values
            var first = true;
            for (var j=0; j<subject_columns.length; j++) {
                var prop = columns[j];
                if (!first) tsvData += '\t';
                if (prop == 'vdjserver_uuid') { 
                    tsvData += metadataList[i]['uuid'];
                } else if (prop in value) {
                    if (schema.is_ontology(prop)) {
                        if (value[prop]['id'] != null) {
                            tsvData += sanitizeTSVCell(value[prop]['id']);
                        }
                    } else if (value[prop] != null) {
                        tsvData += sanitizeTSVCell(value[prop]);
                    }
                }
                first = false;
            } //end for

            // diagnosis values
            for (let z = 0; z < max_diag; ++z) {
                //var diagnosis_name = 'diagnosis.' + z + '.' + diagnosis_columns[k];
                if (z >= metadataList[i]['value']['diagnosis'].length) {
                    // fill out
                    for (let k=0; k<diagnosis_columns.length; k++) tsvData += '\t';
                } else {
                    let diag = metadataList[i]['value']['diagnosis'][z];
                    for (var k=0; k<diagnosis_columns.length; k++) {
                        var prop = diagnosis_columns[k];

                        tsvData += '\t';
                        if (prop in diag) {
                            if (diagnosisSchema.is_ontology(prop)) {
                                if (diag[prop]['id'] != null) {
                                    tsvData += sanitizeTSVCell(diag[prop]['id']);
                                }
                            } else if (diag[prop] != null) {
                                tsvData += sanitizeTSVCell(diag[prop]);
                            }
                        }
                    }
                }
            }
            tsvData += '\n';
        }
    } else if (tableName == 'sample_processing') {
        // sample table is a simplified version of the repertoires
        // with sample actually being the sample processing record

        // gather the repertoire objects
        var repertoireMetadata = await ProjectController.gatherRepertoireMetadataForProject(username, projectUuid, true)
            .catch(function(error) {
                msg = config.log.error(context, 'tapisIO.gatherRepertoireMetadataForProject, error: ' + error);
            });
        if (msg) {
            webhookIO.postToSlack(msg);
            return apiResponseController.sendError(msg, 500, response);
        }

        config.log.info(context, 'gathered ' + repertoireMetadata.length + ' repertoire metadata for project: ' + projectUuid);
        //console.log(JSON.stringify(repertoireMetadata, null, 2));

        // determine columns to be exported from the schema
        var columns = [ 'repertoire_id', 'subject_id' ];

        var schema = new vdj_schema.SchemaDefinition('SampleProcessing');
        var sample_columns = [];
        for (let i in schema.properties) {
            if (schema.type(i) == 'array') continue;
            if ((schema.type(i) == 'object') && (! schema.is_ontology(i))) continue;
            columns.push(i);
            sample_columns.push(i);
        }

        // we handle the pcr target and sequencing data files specially
        var pcrSchema = new airr.SchemaDefinition('PCRTarget');
        var pcr_columns = [];
        for (let i in pcrSchema.properties) {
            if (schema.type(i) == 'array') continue;
            if ((schema.type(i) == 'object') && (! schema.is_ontology(i))) continue;
            pcr_columns.push(i);
        }

        // determine max pcr target entries
        let max_pcr = 1;
        for (let i = 0; i < repertoireMetadata.length; ++i) {
            let rep = repertoireMetadata[i];
            for (let j = 0; j < rep['sample'].length; ++j) {
                if (rep['sample'][j]['pcr_target'].length > max_pcr)
                    max_pcr = rep['sample'][j]['pcr_target'].length;
            }
        }

        for (let j = 0; j < max_pcr; ++j) {
            for (let i in pcr_columns) columns.push('pcr_target.' + j + '.' + pcr_columns[i]);
        }

        var sdSchema = new airr.SchemaDefinition('SequencingData');
        var sd_columns = [];
        for (let i in sdSchema.properties) {
            if (schema.type(i) == 'array') continue;
            if ((schema.type(i) == 'object') && (! schema.is_ontology(i))) continue;
            columns.push('sequencing_files.' + i);
            sd_columns.push(i);
        }

        // console.log(sample_columns);
        // console.log(pcr_columns);
        // console.log(sd_columns);


        // header
        tsvData = columns.join('\t') + '\n';

        // loop through repertoires
        for (var i = 0; i < repertoireMetadata.length; ++i){
            var p = 0;
            var value = repertoireMetadata[i];

            

            // for each sample
            for (let k = 0; k < value['sample'].length; k++){
                //initialize for each sample
                tsvData += value['repertoire_id'];
                tsvData += '\t';
                tsvData += sanitizeTSVCell(value['subject']['subject_id']);

                var sampleData = value['sample'][k];

                // define if necessary
                if (!sampleData['sample_processing_id']) {
                    if (sampleData['vdjserver'] && sampleData['vdjserver']['vdjserver_uuid'])
                        sampleData['sample_processing_id'] = sampleData['vdjserver']['vdjserver_uuid'];
                }

                //sample values
                for (var j=0; j<sample_columns.length; j++){
                    var prop = sample_columns[j];

                    tsvData += '\t';
                    if (schema.is_ontology(prop)){
                        //console.log(prop, sampleData[prop]);
                        if (sampleData[prop] && sampleData[prop]['id'] != null){
                            tsvData += sanitizeTSVCell(sampleData[prop]['id']);
                        }
                    }else if(sampleData[prop] != null){
                        tsvData += sanitizeTSVCell(sampleData[prop]);
                    }
                }

                // iterate through pcr_target(s)
                for (var j = 0; j < max_pcr; ++j) {
                    if (j >= sampleData['pcr_target'].length){
                        // fill out empty columns
                        for (let l=0; l < pcr_columns.length; l++) tsvData += '\t';
                    }else{
                        var pcrTarget = sampleData['pcr_target'][j];
                        for (let k = 0; k < pcr_columns.length; ++k) {
                            let prop = pcr_columns[k];
                            tsvData += '\t';
                            if (pcrSchema.is_ontology(prop)){
                                if(pcrTarget[prop] && pcrTarget[prop]['id'] != null){
                                    tsvData += sanitizeTSVCell(pcrTarget[prop]['id']);
                                }
                            }else if(pcrTarget[prop] != null){
                                tsvData += sanitizeTSVCell(pcrTarget[prop]);
                            }
                        }
                    }
                }

                // sequencing data values
                for (let j = 0; j < sd_columns.length; ++j) {
                    let prop = sd_columns[j];

                    let seqData = sampleData['sequencing_files'];
                    tsvData += '\t';
                    if (sdSchema.is_ontology(prop)){
                        if (seqData[prop] && seqData[prop]['id'] != null){
                            tsvData += sanitizeTSVCell(seqData[prop]['id']);
                        }
                    }else if (seqData[prop] != null){
                        tsvData += sanitizeTSVCell(seqData[prop]);
                    }
                }

                // each sample in the repertoire is on its own row
                // this avoids explosion of columns with sample indexing, e.g. sample.0.sample_id
                tsvData += '\n';
            }
        }

        //console.log("PRINTING TSV DATA")
        //console.log(tsvData);

    }

    var buffer = Buffer.from(tsvData);
    await tapisIO.uploadFileToProjectTempDirectory(projectUuid, tableName + '_metadata.tsv', buffer)
        .catch(function(error) {
            msg = config.log.error(context, 'tapisIO.uploadFileToProjectTempDirectory, error: ' + error);
        });
    if (msg) {
        webhookIO.postToSlack(msg);
        return apiResponseController.sendError(msg, 500, response);
    }

    config.log.info(context, 'Successfully exported metadata to ' + tableName + '_metadata.tsv');
    apiResponseController.sendSuccess({ file: tableName + '_metadata.tsv' }, response);
};

/*
// Create download postit for public project file

ProjectController.createPublicPostit = function(request, response) {
    var projectUuid = request.params.projectUuid;
    var fileUuid = request.params.fileUuid;

    if (!projectUuid) {
        console.error('VDJ-API ERROR: ProjectController.createPublicPostit - missing Project id parameter');
        apiResponseController.sendError('Project id required.', 400, response);
        return;
    }

    if (!fileUuid) {
        console.error('VDJ-API ERROR: ProjectController.createPublicPostit - missing Metadata id parameter');
        apiResponseController.sendError('Metadata id required.', 400, response);
        return;
    }

    console.log('VDJ-API INFO: ProjectController.createPublicPostit - start, project: ' + projectUuid + ' file: ' + fileUuid);

    // Creating a postit requires a POST which cannot be done by
    // the guest account, so we create it here. The postit is used
    // for downloading public project data and job files.

    var msg = null;
    ServiceAccount.getToken()
        .then(function(token) {
            return tapisIO.getProjectMetadata(ServiceAccount.accessToken(), projectUuid);
        })
        .then(function(projectMetadata) {
            // Verify it is a public project
            if (projectMetadata.name == 'publicProject') {
                return tapisIO.getMetadata(fileUuid);
            } else {
                msg = 'VDJ-API ERROR: ProjectController.createPublicPostit - project ' + projectUuid + ' is not a public project.';
                return Q.reject(new Error(msg));
            }
        })
        .then(function(fileMetadata) {
            if (fileMetadata.value.projectUuid != projectUuid) {
                msg = 'VDJ-API ERROR: ProjectController.createPublicPostit - file ' + fileUuid + ' is not a valid project file.';
                return Q.reject(new Error(msg));
            } else if (fileMetadata.name == 'projectFile') {
                // if project data file
                return tapisIO.createCommunityFilePostit(projectUuid, 'files/' + fileMetadata.value.name);
            } else if (fileMetadata.name == 'projectJobFile') {
                // if project job file
                return tapisIO.createCommunityFilePostit(projectUuid, 'analyses/' + fileMetadata.value.relativeArchivePath + '/' + fileMetadata.value.name);
            } else {
                msg = 'VDJ-API ERROR: ProjectController.createPublicPostit - file ' + fileUuid + ' is not a valid project file.';
                return Q.reject(new Error(msg));
            }
        })
        .then(function(targetUrl) {
            console.log('VDJ-API INFO: ProjectController.createPublicPostit - done, project: ' + projectUuid + ' file: ' + fileUuid);

            return apiResponseController.sendSuccess(targetUrl, response);
        })
        .catch(function(error) {
            if (!msg) msg = 'VDJ-API ERROR: ProjectController.createPublicPostit - project ' + projectUuid + ' error ' + error;
            console.error(msg);
            webhookIO.postToSlack(msg);
            return apiResponseController.sendError(msg, 500, response);
        })
        ;
};
*/
