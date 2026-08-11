import * as cdk from 'aws-cdk-lib';
import { NetworkStack } from '../lib/network-stack';
import { DatabaseStack } from '../lib/database-stack';
import { BackendStack } from '../lib/backend-stack';
import { DockerStack } from '../lib/docker-stack';
import { EnvToSSMStack } from '../lib/env-stack';

const app = new cdk.App();

// Retrieve context parameters
const stagingName = app.node.tryGetContext('stagingName') || 'Test';
const serviceName = app.node.tryGetContext('serviceName') || 'Social';
const envFilePath = app.node.tryGetContext('envFilePath') || '.system.env';
const ecsDesiredCount = app.node.tryGetContext('ecsDesiredCount');
const ecsMinCapacity = app.node.tryGetContext('ecsMinCapacity');
const ecsMaxCapacity = app.node.tryGetContext('ecsMaxCapacity');
const ecsCpu = app.node.tryGetContext('ecsCpu');
const ecsMemoryMiB = app.node.tryGetContext('ecsMemoryMiB');
const ecsRequestsPerTarget = app.node.tryGetContext('ecsRequestsPerTarget');
const ecsClusterName = app.node.tryGetContext('ecsClusterName');

// Define the environment (AWS Account and Region)
const env = { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION };

const networkStack = new NetworkStack(app, `${stagingName}-NetworkStack`, { 
    env,
    stagingName: stagingName
});

const databaseStack = new DatabaseStack(app, `${stagingName}-DatabaseStack`, {
    env,
    vpc: networkStack.vpc,
    stagingName: stagingName
});

const dockerStack = new DockerStack(app, `${stagingName}-DockerStack-${serviceName}`, { 
    env,
    serviceName,
    stagingName: stagingName
});

new EnvToSSMStack(app, `${stagingName}-EnvToSSMStack-${serviceName}`, {
    env,
    envFilePath,
    serviceName,
    stagingName: stagingName
});

// Assuming serviceName is set and valid
const selectedRepo = dockerStack.ecrRepos[serviceName] || dockerStack.ecrRepos['Social'];

if (!selectedRepo) {
    throw new Error(`ECR repository for service ${serviceName} not found.`);
}

new BackendStack(app, `${stagingName}-BackendStack-${serviceName}`, {
    env,
    vpc: networkStack.vpc, // Pass the VPC for ECS
    serviceName: serviceName,
    databaseEndpoint: databaseStack.databaseCluster.clusterEndpoint.hostname, // Pass the RDS endpoint
    databaseSecretArn: databaseStack.databaseCluster.secret?.secretArn || '', // Pass the RDS secret ARN
    databaseSecurityGroup: databaseStack.databaseSecurityGroup,
    ecrRepo: selectedRepo,
    stagingName: stagingName,
    ecsDesiredCount,
    ecsMinCapacity,
    ecsMaxCapacity,
    ecsCpu,
    ecsMemoryMiB,
    ecsRequestsPerTarget,
    ecsClusterName,
});