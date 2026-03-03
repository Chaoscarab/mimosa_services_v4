const { createRecord, readRecord, deleteRecord } = require('../../../../utilities/database/postgres/queries/CorePgCRUD')

/**
 * Create a new incident for this media account
 * @param {string} type - The incident type (e.g., 'paused', 'error', 'api_limit')
 * @param {string} data - Incident data as string (e.g., error message)
 */
async function createIncident(type, data = '') {
    try {
        this.logger.info('Creating incident', {
            mediaAccountId: this.mediaAccountId,
            type: type,
            dataLength: data ? data.length : 0
        });

        const incident = {
            mediaAccountId: this.mediaAccountId,
            type: type,
            data: data || ''
        };

        const result = await createRecord('IncidentTracker', incident, this.logger);
        
        if (result.data && result.data.length > 0) {
            this.logger.info('Incident created successfully', {
                incidentId: result.data[0].id,
                type: type
            });
            return result.data[0];
        } else {
            this.logger.error('Failed to create incident - no data returned', {
                type: type,
                data: data
            });
            return null;
        }
    } catch (error) {
        this.logger.error('Error creating incident', {
            type: type,
            error: error.message,
            stack: error.stack
        });
        throw error;
    }
}

/**
 * Get all incidents for this media account
 */
async function getIncidents() {
    try {
        this.logger.debug('Fetching incidents for media account', {
            mediaAccountId: this.mediaAccountId
        });

        const result = await readRecord('IncidentTracker', {
            mediaAccountId: this.mediaAccountId
        }, this.logger);

        if (result.data && Array.isArray(result.data)) {
            this.logger.info('Incidents retrieved', {
                count: result.data.length,
                mediaAccountId: this.mediaAccountId
            });
            return result.data;
        } else {
            this.logger.debug('No incidents found', {
                mediaAccountId: this.mediaAccountId
            });
            return [];
        }
    } catch (error) {
        this.logger.error('Error fetching incidents', {
            error: error.message,
            stack: error.stack
        });
        throw error;
    }
}

/**
 * Get incidents of a specific type for this media account
 * @param {string} type - The incident type to filter by
 */
async function getIncidentsByType(type) {
    try {
        const incidents = await this.getIncidents();
        const filtered = incidents.filter(incident => incident.type === type);
        
        this.logger.debug('Incidents filtered by type', {
            type: type,
            count: filtered.length
        });
        
        return filtered;
    } catch (error) {
        this.logger.error('Error fetching incidents by type', {
            type: type,
            error: error.message,
            stack: error.stack
        });
        throw error;
    }
}

/**
 * Delete an incident by ID
 * @param {string} incidentId - The incident ID to delete
 */
async function deleteIncident(incidentId) {
    try {
        this.logger.info('Deleting incident', {
            incidentId: incidentId
        });

        const result = await deleteRecord('IncidentTracker', incidentId, this.logger);
        
        this.logger.info('Incident deleted successfully', {
            incidentId: incidentId
        });
        
        return result;
    } catch (error) {
        this.logger.error('Error deleting incident', {
            incidentId: incidentId,
            error: error.message,
            stack: error.stack
        });
        throw error;
    }
}

/**
 * Delete all incidents of a specific type for this media account
 * @param {string} type - The incident type to delete
 */
async function deleteIncidentsByType(type) {
    try {
        const incidents = await this.getIncidentsByType(type);
        
        this.logger.info('Deleting incidents by type', {
            type: type,
            count: incidents.length
        });

        for (const incident of incidents) {
            await this.deleteIncident(incident.id);
        }

        this.logger.info('All incidents of type deleted', {
            type: type,
            deletedCount: incidents.length
        });

        return incidents.length;
    } catch (error) {
        this.logger.error('Error deleting incidents by type', {
            type: type,
            error: error.message,
            stack: error.stack
        });
        throw error;
    }
}

module.exports = {
    createIncident,
    getIncidents,
    getIncidentsByType,
    deleteIncident,
    deleteIncidentsByType
};
