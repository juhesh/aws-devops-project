import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecsPatterns from 'aws-cdk-lib/aws-ecs-patterns';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as ssm from 'aws-cdk-lib/aws-ssm';

interface MumbaiBackendStackProps extends cdk.StackProps {
    vpc: ec2.Vpc;
    serviceName: string;
    stagingName: string;
    ecrRepo: ecr.Repository;
    certificateArn?: string;
    enableHttps?: boolean;
    databaseEndpoint?: string;
    databaseSecretArn?: string;
    ecsDesiredCount?: number;
    ecsMinCapacity?: number;
    ecsMaxCapacity?: number;
    ecsCpu?: number;
    ecsMemoryMiB?: number;
    ecsRequestsPerTarget?: number;
    containerPort?: number;
}

export class MumbaiBackendStack extends cdk.Stack {
    constructor(scope: Construct, id: string, props: MumbaiBackendStackProps) {
        super(scope, id, props);

        const namespace = `/${props.stagingName}/cness-env/${props.serviceName}/`;
        const ecsDesiredCount = props.ecsDesiredCount ?? 1;
        const ecsMinCapacity = props.ecsMinCapacity ?? 1;
        const ecsMaxCapacity = props.ecsMaxCapacity ?? 10;
        const ecsCpu = props.ecsCpu ?? 4096;
        const ecsMemoryMiB = props.ecsMemoryMiB ?? 8192;
        const ecsRequestsPerTarget = props.ecsRequestsPerTarget ?? 1000;
        const containerPort = props.containerPort ?? 5025;

        const backendSecurityGroupName = `sg_${props.stagingName}_backend_${props.serviceName}`;
        const albSecurityGroupName = `sg_${props.stagingName}_alb_${props.serviceName}`;

        const ssmParameters = this.fetchSSMParameters(namespace);
        const imageTag = ssm.StringParameter.valueForStringParameter(
            this,
            `/${props.stagingName.toLowerCase()}/latest-tag/cness-${props.serviceName.toLowerCase()}-repo`,
        );

        const enableHttps = props.enableHttps ?? false;
        if (enableHttps && !props.certificateArn) {
            throw new Error('certificateArn is required when enableHttps is true');
        }

        const ecsSecurityGroup = new ec2.SecurityGroup(this, backendSecurityGroupName, {
            securityGroupName: backendSecurityGroupName,
            vpc: props.vpc,
            allowAllOutbound: true,
            description: `Security group for ECS Fargate tasks for ${props.stagingName}`,
        });

        const albSecurityGroup = new ec2.SecurityGroup(this, albSecurityGroupName, {
            securityGroupName: albSecurityGroupName,
            description: `Cness ALB Security Group for ${props.stagingName}`,
            vpc: props.vpc,
            allowAllOutbound: true,
        });

        if (enableHttps) {
            albSecurityGroup.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'Allow HTTPS');
        }
        albSecurityGroup.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(80), 'Allow HTTP');

        const clusterName = `${props.stagingName}_Cness_${props.serviceName}_Backend_Cluster`;
        const cluster = new ecs.Cluster(this, clusterName, {
            vpc: props.vpc,
            clusterName,
        });

        const fargateTaskDefinition = new ecs.FargateTaskDefinition(this, 'BackendTaskDef', {
            memoryLimitMiB: ecsMemoryMiB,
            cpu: ecsCpu,
        });

        const container = fargateTaskDefinition.addContainer(
            `${props.stagingName}_BackendContainer_${props.serviceName}`,
            {
                image: ecs.ContainerImage.fromEcrRepository(props.ecrRepo, imageTag),
                logging: ecs.LogDriver.awsLogs({
                    streamPrefix: `${props.stagingName}-${props.serviceName}-service`,
                }),
            },
        );

        Object.entries(ssmParameters).forEach(([key, value]) => {
            container.addSecret(key, value);
        });

        // App S3 client reads AWS_BUCKET_NEW.* env vars (not AWS_REGION)
        container.addEnvironment('AWS_REGION_NEW', 'us-east-1');
        container.addEnvironment('AWS_BUCKET_NAME_NEW', ssm.StringParameter.valueForStringParameter(this, `${namespace}AWS_BUCKET_NAME`));
        container.addEnvironment('AWS_ACCESS_KEY_ID_NEW', ssm.StringParameter.valueForStringParameter(this, `${namespace}AWS_ACCESS_KEY_ID`));
        container.addEnvironment('AWS_SECRET_ACCESS_KEY_NEW', ssm.StringParameter.valueForStringParameter(this, `${namespace}AWS_SECRET_ACCESS_KEY`));

        if (props.databaseEndpoint && props.databaseSecretArn) {
            const databaseSecret = secretsmanager.Secret.fromSecretCompleteArn(
                this,
                'DatabaseSecret',
                props.databaseSecretArn,
            );
            container.addEnvironment('DB_HOST', props.databaseEndpoint);
            container.addSecret('DB_PASSWORD', ecs.Secret.fromSecretsManager(databaseSecret, 'password'));
            container.addSecret('DB_USER', ecs.Secret.fromSecretsManager(databaseSecret, 'username'));
            container.addSecret('DB_PORT', ecs.Secret.fromSecretsManager(databaseSecret, 'port'));
            container.addSecret('DB_NAME', ecs.Secret.fromSecretsManager(databaseSecret, 'username'));

            databaseSecret.grantRead(fargateTaskDefinition.obtainExecutionRole());
        }

        container.addPortMappings({ containerPort });

        const fargateService = new ecsPatterns.ApplicationLoadBalancedFargateService(
            this,
            `${props.stagingName}_Cness_${props.serviceName}_Backend_Service`,
            {
                serviceName: `${props.stagingName}_Cness_${props.serviceName}_Backend_Service`,
                cluster,
                taskDefinition: fargateTaskDefinition,
                publicLoadBalancer: true,
                desiredCount: ecsDesiredCount,
                securityGroups: [ecsSecurityGroup],
                assignPublicIp: false,
                enableExecuteCommand: true,
                healthCheckGracePeriod: cdk.Duration.seconds(120),
                minHealthyPercent: 0,
                ...(enableHttps && props.certificateArn
                    ? {
                        protocol: elbv2.ApplicationProtocol.HTTPS,
                        certificate: acm.Certificate.fromCertificateArn(
                            this,
                            'AlbCertificate',
                            props.certificateArn,
                        ),
                        redirectHTTP: true,
                        listenerPort: 443,
                    }
                    : {}),
            },
        );

        fargateService.targetGroup.configureHealthCheck({
            path: '/get/welcome',
            interval: cdk.Duration.seconds(30),
            timeout: cdk.Duration.seconds(5),
            healthyThresholdCount: 2,
            unhealthyThresholdCount: 2,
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

        const albScheme = enableHttps ? 'https' : 'http';
        new cdk.CfnOutput(this, `${props.stagingName}BackendALBURL`, {
            value: `${albScheme}://${fargateService.loadBalancer.loadBalancerDnsName}`,
            description: 'Mumbai ALB URL — test with GET /get/welcome',
        });

        new cdk.CfnOutput(this, 'ClusterName', {
            value: clusterName,
            description: 'Mumbai ECS cluster name',
        });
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
            'AWS_BUCKET_NAME_NEW',
            'AWS_REGION_NEW',
            'AWS_ACCESS_KEY_ID_NEW',
            'AWS_SECRET_ACCESS_KEY_NEW',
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
                ssm.StringParameter.fromStringParameterName(this, `SSM_${paramName}`, fullPath),
            );
        });

        return parameters;
    }
}
