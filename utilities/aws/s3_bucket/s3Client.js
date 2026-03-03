const { S3Client } = require('@aws-sdk/client-s3');
const config = require('@config');

// Create a single S3 client instance
const s3 = new S3Client({
  region: config.aws.s3Bucket.bucketRegion,
  credentials: {
    accessKeyId: config.aws.s3Bucket.accessKeyId,
    secretAccessKey: config.aws.s3Bucket.secretAccessKey,
  }
});

module.exports = { s3 }; // Export as object to match destructured import