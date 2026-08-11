import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecsPatterns from 'aws-cdk-lib/aws-ecs-patterns';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import * as apig from 'aws-cdk-lib/aws-apigatewayv2';

interface BackendStackProps extends cdk.StackProps {
    vpc: ec2.Vpc;
    serviceName: string;
    databaseEndpoint: string;
    databaseSecretArn: string;
    databaseSecurityGroup: ec2.SecurityGroup,
    ecrRepo: ecr.Repository;
    stagingName: string;
    ecsDesiredCount?: number;
    ecsMinCapacity?: number;
    ecsMaxCapacity?: number;
    ecsCpu?: number;
    ecsMemoryMiB?: number;
    ecsRequestsPerTarget?: number;
    ecsClusterName?: string;
}

export class BackendStack extends cdk.Stack {
    constructor(scope: Construct, id: string, props: BackendStackProps) {
        super(scope, id, props);

        const namespace = `/${props.stagingName}/cness-env/${props.serviceName}/`;

        const ecsDesiredCount = props.ecsDesiredCount ?? 1;
        const ecsMinCapacity = props.ecsMinCapacity ?? 1;
        const ecsMaxCapacity = props.ecsMaxCapacity ?? 10;
        const ecsCpu = props.ecsCpu ?? 1024;
        const ecsMemoryMiB = props.ecsMemoryMiB ?? 3072;
        const ecsRequestsPerTarget = props.ecsRequestsPerTarget ?? 1000;
        
        const backendSecurityGroupName = `sg_${props.stagingName}_backend_${props.serviceName}`
        const albSecurityGroupName = `sg_${props.stagingName}_alb_${props.serviceName}`
        
        const ssmParameters = this.fetchSSMParameters(namespace);
        const databaseSecret = secretsmanager.Secret.fromSecretCompleteArn( this, 'DatabaseSecret', props.databaseSecretArn );
        const imageTag = ssm.StringParameter.valueForStringParameter(this, `/${props.stagingName.toLocaleLowerCase()}/latest-tag/cness-${props.serviceName.toLocaleLowerCase()}-repo`);

        const ecsSecurityGroup = new ec2.SecurityGroup(this, backendSecurityGroupName, {
            securityGroupName: backendSecurityGroupName,
            vpc: props.vpc,
            allowAllOutbound: true,
            description: `Security group for ECS Fargate tasks for ${props.stagingName}`,
        });

        const albSecurityGroup = new ec2.SecurityGroup(this, albSecurityGroupName, {
            securityGroupName: albSecurityGroupName,
            description: `Cness Application Load Balancer Security Group for ${props.stagingName}`,
            vpc: props.vpc,
            allowAllOutbound: true,
        })
    
        albSecurityGroup.addIngressRule(
            ec2.Peer.anyIpv4(),
            ec2.Port.tcp(80),
            `Allow HTTP traffic for ${props.stagingName}`
        );

        // Use the existing ECS cluster — CDK must NOT create a new cluster
        const clusterName = props.ecsClusterName
            ?? `${props.stagingName}_Cness_${props.serviceName}_Backend_Cluster`;
        const cluster = ecs.Cluster.fromClusterAttributes(this, 'BackendCluster', {
            clusterName,
            vpc: props.vpc,
        });

        // ECS Task Definition
        const fargateTaskDefinition = new ecs.FargateTaskDefinition(this, 'BackendTaskDef', {
            memoryLimitMiB: ecsMemoryMiB,
            cpu: ecsCpu,
        });

        const container = fargateTaskDefinition.addContainer(`${props.stagingName}_BackendContainer_${props.serviceName}`, {
            image: ecs.ContainerImage.fromEcrRepository(props.ecrRepo, imageTag),
            logging: ecs.LogDriver.awsLogs({ streamPrefix: `${props.stagingName}-${props.serviceName}-service` }),
        });

        Object.entries(ssmParameters).forEach(([key, value]) => {
            container.addSecret(key, value);
        });

        container.addEnvironment('DB_HOST', props.databaseEndpoint);
        container.addSecret('DB_PASSWORD', ecs.Secret.fromSecretsManager(databaseSecret, 'password'));
        container.addSecret('DB_USER', ecs.Secret.fromSecretsManager(databaseSecret, 'username'));
        container.addSecret('DB_PORT', ecs.Secret.fromSecretsManager(databaseSecret, 'port'));
        container.addSecret('DB_NAME', ecs.Secret.fromSecretsManager(databaseSecret, 'username'));
        container.addPortMappings({ containerPort: 5025 });

        // ECS Fargate Service with ALB
        const fargateService = new ecsPatterns.ApplicationLoadBalancedFargateService(this, `${props.stagingName}_Cness_${props.serviceName}_Backend_Service`, {
            serviceName: `${props.stagingName}_Cness_${props.serviceName}_Backend_Service`,
            cluster,
            taskDefinition: fargateTaskDefinition,
            publicLoadBalancer: true,
            desiredCount: ecsDesiredCount,
            securityGroups: [ecsSecurityGroup],
            assignPublicIp: false,
            enableExecuteCommand: true,
        });

        const backendToDatabaseSecurityGroup = ec2.SecurityGroup.fromSecurityGroupId(
            this,
            `${props.stagingName}DatabaseSecurityGroup`,
            props.databaseSecurityGroup.securityGroupId,
        );

        backendToDatabaseSecurityGroup.addIngressRule(
            fargateService.service.connections.securityGroups[0],
            ec2.Port.tcp(5432),
        );

        const listener = fargateService.listener; // ALB Listener
        const targetGroup = fargateService.targetGroup; // Target Group

        // Configure health check for the target group
        targetGroup.configureHealthCheck({
            path: '/get/welcome', // The health check endpoint path
            interval: cdk.Duration.seconds(30), // Health check interval
            timeout: cdk.Duration.seconds(5),   // Health check timeout
            healthyThresholdCount: 2,           // Number of successful checks before considering healthy
            unhealthyThresholdCount: 2,         // Number of failed checks before considering unhealthy
        });

        const scaling = fargateService.service.autoScaleTaskCount({
            minCapacity: ecsMinCapacity,
            maxCapacity: ecsMaxCapacity,
        });

        scaling.scaleOnRequestCount('RequestScaling', {
            requestsPerTarget: ecsRequestsPerTarget,
            targetGroup: fargateService.targetGroup,
            scaleInCooldown: cdk.Duration.seconds(120),
            scaleOutCooldown: cdk.Duration.seconds(30),
        });

        scaling.scaleOnCpuUtilization('CpuScaling', {
            targetUtilizationPercent: 60,
            scaleInCooldown: cdk.Duration.seconds(120),
            scaleOutCooldown: cdk.Duration.seconds(30),
        });

        // Output the ALB URL
        new cdk.CfnOutput(this, `${props.stagingName}BackendALBURL`, {
            value: `http://${fargateService.loadBalancer.loadBalancerDnsName}`,
            description: 'The URL of the Application Load Balancer for the backend service',
        });

        // Integrate API Gateway with ALB using HTTP API
        const httpVpcLink = new apig.CfnVpcLink(this, "HttpVpcLink", {
            name: `${props.stagingName}${props.serviceName}VpcLink`,
            subnetIds: props.vpc.privateSubnets.map(m => m.subnetId),
            securityGroupIds: [albSecurityGroup.securityGroupId]
        });

        const httpApi = new apig.HttpApi(this, 'HttpApiGateway', {
            createDefaultStage: true,
        });

        const integration = new apig.CfnIntegration(this, 'HttpApiIntegration', {
            apiId: httpApi.apiId,
            connectionId: httpVpcLink.ref,
            connectionType: 'VPC_LINK',
            description: `Integration with ALB for ${props.serviceName} in ${props.stagingName}`,
            integrationMethod: 'ANY',
            integrationType: 'HTTP_PROXY',
            integrationUri: listener.listenerArn,
            payloadFormatVersion: '1.0',
        });

        new apig.CfnRoute(this, 'Route', {
            apiId: httpApi.apiId,
            routeKey: 'ANY /{proxy+}',
            target: `integrations/${integration.ref}`,
        });

        new cdk.CfnOutput(this, 'APIUrl', { value: httpApi.url! });

    }

    private fetchSSMParameters(namespace: string): { [key: string]: ecs.Secret } {
        const parameters: { [key: string]: ecs.Secret } = {};

        const ssmParameterNames = [
        'SERVER_PORT',
        'SECRET_KEY',
        'ECY_ALGO',
        'ECY_KEY',
        'ECY_IV',
        'AWS_BUCKET_NAME',
        'AWS_REGION',
        'AWS_ACCESS_KEY_ID',
        'AWS_SECRET_ACCESS_KEY',
        'MAIL_USER',
        'MAIL_PASS',
        'IMAGE_BASE_URL',
        'WEB_LINK',
        ];

        ssmParameterNames.forEach((paramName) => {
        const fullPath = `${namespace}${paramName}`;
        parameters[paramName] = ecs.Secret.fromSsmParameter(
            ssm.StringParameter.fromStringParameterName(this, `SSM_${paramName}`, fullPath)
        );
        });

        return parameters;
    }
}