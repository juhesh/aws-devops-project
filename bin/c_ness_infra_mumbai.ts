import * as cdk from 'aws-cdk-lib';
import { NetworkStack } from '../lib/network-stack';
import { DockerStack } from '../lib/docker-stack';
import { EnvToSSMStack } from '../lib/env-stack';
import { MumbaiBackendStack } from '../lib/mumbai-backend-stack';
// import { MumbaiDatabaseReplicaStack } from '../lib/mumbai-database-replica-stack';

const app = new cdk.App();

const stagingName = app.node.tryGetContext('mumbaiStagingName') || 'mumbai';
const serviceName = app.node.tryGetContext('mumbaiServiceName') || 'Scratch';
const envFilePath = app.node.tryGetContext('mumbaiEnvFilePath') || '.scratch.env';
const certificateArn = app.node.tryGetContext('mumbaiCertificateArn');
const enableHttps = app.node.tryGetContext('mumbaiEnableHttps') === true;
// const deployDatabaseReplica = app.node.tryGetContext('mumbaiDeployDatabaseReplica') === true;
// const sourceStagingName = app.node.tryGetContext('mumbaiSourceStagingName') || 'uat';
// const sourceRegion = app.node.tryGetContext('mumbaiSourceRegion') || 'us-east-1';
// const sourceClusterIdentifier = app.node.tryGetContext('mumbaiSourceClusterIdentifier');
const sourceDatabaseSecretArn = app.node.tryGetContext('mumbaiSourceDatabaseSecretArn');
const sourceDatabaseEndpoint = app.node.tryGetContext('mumbaiSourceDatabaseEndpoint');

const ecsDesiredCount = app.node.tryGetContext('ecsDesiredCount');
const ecsMinCapacity = app.node.tryGetContext('ecsMinCapacity');
const ecsMaxCapacity = app.node.tryGetContext('ecsMaxCapacity');
const ecsCpu = app.node.tryGetContext('ecsCpu');
const ecsMemoryMiB = app.node.tryGetContext('ecsMemoryMiB');
const ecsRequestsPerTarget = app.node.tryGetContext('ecsRequestsPerTarget');
const containerPort = app.node.tryGetContext('containerPort');

if (enableHttps && !certificateArn) {
    throw new Error(
        'mumbaiCertificateArn is required when mumbaiEnableHttps is true (ACM certificate in ap-south-1).',
    );
}

if (!sourceDatabaseSecretArn) {
    throw new Error(
        'mumbaiSourceDatabaseSecretArn is required — use the us-east-1 primary DB secret ARN.',
    );
}

const mumbaiEnv = {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: 'ap-south-1',
};

const networkStack = new NetworkStack(app, `${stagingName}-NetworkStack`, {
    env: mumbaiEnv,
    stagingName,
});

const dockerStack = new DockerStack(app, `${stagingName}-DockerStack-${serviceName}`, {
    env: mumbaiEnv,
    serviceName,
    stagingName,
});

new EnvToSSMStack(app, `${stagingName}-EnvToSSMStack-${serviceName}`, {
    env: mumbaiEnv,
    envFilePath,
    serviceName,
    stagingName,
});

const selectedRepo = dockerStack.ecrRepos[serviceName];
if (!selectedRepo) {
    throw new Error(`ECR repository for service ${serviceName} not found.`);
}

// Mumbai uses us-east-1 reader endpoint (cross-region). Read replica stack disabled — not supported for Aurora Serverless v2.
const databaseEndpoint = sourceDatabaseEndpoint;
const databaseSecretArn = sourceDatabaseSecretArn;

// if (deployDatabaseReplica) {
//     const databaseReplicaStack = new MumbaiDatabaseReplicaStack(app, `${stagingName}-DatabaseReplicaStack`, {
//         env: mumbaiEnv,
//         vpc: networkStack.vpc,
//         stagingName,
//         sourceStagingName,
//         sourceRegion,
//         sourceClusterIdentifier,
//         sourceSecretArn: sourceDatabaseSecretArn,
//     });
//     databaseEndpoint = databaseReplicaStack.readerEndpoint;
//     databaseSecretArn = databaseReplicaStack.databaseSecretArn;
// }

const backendStack = new MumbaiBackendStack(app, `${stagingName}-BackendStack-${serviceName}`, {
    env: mumbaiEnv,
    vpc: networkStack.vpc,
    serviceName,
    stagingName,
    ecrRepo: selectedRepo,
    certificateArn,
    enableHttps,
    databaseEndpoint,
    databaseSecretArn,
    ecsDesiredCount,
    ecsMinCapacity,
    ecsMaxCapacity,
    ecsCpu,
    ecsMemoryMiB,
    ecsRequestsPerTarget,
    containerPort,
});
