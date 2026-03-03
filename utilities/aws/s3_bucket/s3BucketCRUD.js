let config = require('@config');
const { DeleteObjectsCommand, GetObjectCommand, HeadObjectCommand } = require('@aws-sdk/client-s3');
const {s3} = require('./s3Client');
const { AppLogger } = require('../../winston/winston');
// Initialize the logger
const logger = new AppLogger({...config.winston, logDir: `${config.winston.logDir}/app/s3`});


// Function to delete multiple files from S3
async function deleteMultipleFilesFromS3(s3Keys) {
    try {
        const deleteCommand = new DeleteObjectsCommand({
            Bucket: config.aws.s3Bucket.bucketName,
            Delete: {
                Objects: s3Keys.map(key => ({ Key: key })),
                Quiet: false
            }
        });

        const result = await s3.send(deleteCommand);
        logger.info(`Batch deleted ${s3Keys.length} files from S3`);
        
        return result;
    } catch (error) {
        logger.error('Batch delete from S3 failed:', error);
        throw error;
    }
}

// Check if a file exists in S3
async function checkFileExists(s3Key) {
    try {
        const headCommand = new HeadObjectCommand({
            Bucket: config.aws.s3Bucket.bucketName,
            Key: s3Key
        });

        await s3.send(headCommand);
        return true;
    } catch (error) {
        if (error.name === 'NotFound' || error.$metadata?.httpStatusCode === 404) {
            return false;
        }
        // For other errors, log and rethrow
        logger.error('Check file exists failed:', error);
        throw error;
    }
}

async function getFileFromS3(s3Key) {
    try {
        const getCommand = new GetObjectCommand({
            Bucket: config.aws.s3Bucket.bucketName,
            Key: s3Key
        });

        const result = await s3.send(getCommand);
        // Return the Body stream directly - don't buffer it
        return result.Body;
    } catch (error) {
        logger.error('Get file from S3 failed:', error);
        throw error;
    }
}

// Get file metadata without downloading the body (useful for getting content type, size, etc.)
async function getFileMetadataFromS3(s3Key) {
    try {
        const getCommand = new GetObjectCommand({
            Bucket: config.aws.s3Bucket.bucketName,
            Key: s3Key
        });

        const result = await s3.send(getCommand);
        return {
            contentType: result.ContentType,
            contentLength: result.ContentLength,
            lastModified: result.LastModified,
            metadata: result.Metadata
        };
    } catch (error) {
        logger.error('Get file metadata from S3 failed:', error);
        throw error;
    }
}

module.exports = {
    deleteMultipleFilesFromS3,
    checkFileExists,
    getFileFromS3,
    getFileMetadataFromS3
}