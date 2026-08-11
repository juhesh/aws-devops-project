import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as opensearch from 'aws-cdk-lib/aws-opensearchservice';
import { LambdaDestination } from 'aws-cdk-lib/aws-logs-destinations';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as path from 'path';

interface LogStackProps extends cdk.StackProps {
  vpc: ec2.Vpc;
}

export class LogStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: LogStackProps) {
    super(scope, id, props);

    // Select three subnets from the VPC for OpenSearch
    const subnetSelection = props.vpc.selectSubnets({
      subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      onePerAz: true,
    });

    console.log(subnetSelection.subnetIds);

    if (subnetSelection.subnetIds.length < 3) {
      throw new Error('VPC does not have enough subnets for OpenSearch domain with standby. At least 3 subnets are needed.');
    }

    // Create an OpenSearch domain with dedicated master nodes
    const domain = new opensearch.Domain(this, 'OpenSearchDomain', {
      version: opensearch.EngineVersion.OPENSEARCH_1_3,
      capacity: {
        dataNodeInstanceType: 'm5.large.search',
        dataNodes: 3,
        masterNodeInstanceType: 'm5.large.search',
        masterNodes: 3,
      },
      ebs: {
        volumeSize: 100, // Adjust size as needed
        volumeType: ec2.EbsDeviceVolumeType.GP3, // Specify GP3 for standby configuration
      },
      zoneAwareness: {
        enabled: true,
        availabilityZoneCount: 3, // Ensure this matches your VPC's AZs
      },
      vpc: props.vpc,
      vpcSubnets: [{ subnets: subnetSelection.subnets.slice(0, 3) }],
      nodeToNodeEncryption: true,
      encryptionAtRest: {
        enabled: true,
      },
    });

    // Create a Lambda function to process and forward logs
    const logProcessorFunction = new lambda.Function(this, 'LogProcessorFunction', {
      runtime: lambda.Runtime.NODEJS_18_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, 'lambda')),
      environment: {
        OPENSEARCH_DOMAIN: domain.domainEndpoint,
      },
    });

    // Grant the Lambda function permissions to write to the OpenSearch domain
    domain.grantWrite(logProcessorFunction);

    // Create a CloudWatch Logs subscription filter to trigger the Lambda function
    const logGroup = new logs.LogGroup(this, 'ECSLogGroup', {
      removalPolicy: cdk.RemovalPolicy.DESTROY, // Only for development/testing
    });

    logGroup.addSubscriptionFilter('LogSubscription', {
      destination: new LambdaDestination(logProcessorFunction),
      filterPattern: logs.FilterPattern.allEvents(),
    });

    // IAM Role for Lambda to access CloudWatch Logs and OpenSearch
    logProcessorFunction.addToRolePolicy(new iam.PolicyStatement({
      actions: ['logs:PutLogEvents', 'es:ESHttpPost'],
      resources: ['*'],
    }));

    // Outputs
    new cdk.CfnOutput(this, 'OpenSearchDomainEndpoint', {
      value: domain.domainEndpoint,
      description: 'The endpoint of the OpenSearch domain',
    });
  }
}