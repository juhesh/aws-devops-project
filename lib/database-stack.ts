import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import { aws_logs as logs, aws_secretsmanager as secretsmanager } from "aws-cdk-lib";
import { SecurityGroup } from 'aws-cdk-lib/aws-ec2';


interface DatabaseStackProps extends cdk.StackProps {
  vpc: ec2.Vpc;
  stagingName: string;
}

export class DatabaseStack extends cdk.Stack {
  public readonly databaseCluster: rds.DatabaseCluster;
  public readonly databaseSecurityGroup: ec2.SecurityGroup;

  constructor(scope: Construct, id: string, props: DatabaseStackProps) {
    super(scope, id, props);

    const dbName = `cnessdb`
    const dbClusterIdentifier = `cness-aurora-db-cluster-${props.stagingName}`
    const dbInstanceIdentifier = `cness-aurora-db-instance-${props.stagingName}`
    const subnetGroupName = `cness-aurora-db-subnet-group-${props.stagingName}`
    const databaseSecurityGroupName = `sg_aurora_db_${props.stagingName}`
    const secretsDatabaseIdentifier = `database-admin-secret-${props.stagingName}`
    const secretsDatabaseName = `cnessDBAdminLoginInfo-${props.stagingName}`

    // Create a security group for aurora DB serverless v2
    this.databaseSecurityGroup = new SecurityGroup(this, databaseSecurityGroupName, {
        securityGroupName: databaseSecurityGroupName,
        description: `Cness DB Security Group for ${props.stagingName}`,
        vpc: props.vpc,
        allowAllOutbound: true,
    })

    const subnetGroup = new rds.SubnetGroup(this, subnetGroupName, {
      description: `Cness DB Subnet Group for ${props.stagingName}`,
      vpc: props.vpc,
      subnetGroupName: subnetGroupName,
      vpcSubnets: props.vpc.selectSubnets({
          subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      })
    });

    const dbAdminSecret = new secretsmanager.Secret(this, secretsDatabaseIdentifier, {
      secretName: secretsDatabaseName,
      generateSecretString: {
          excludeCharacters: ":@/\" '",
          generateStringKey: "password",
          passwordLength: 8,
          secretStringTemplate: '{"username": "postgres"}',
      },
    });

    // Create the Aurora PostgreSQL Database Cluster in Private Subnets
    this.databaseCluster = new rds.DatabaseCluster(this, dbClusterIdentifier, {
      engine: rds.DatabaseClusterEngine.auroraPostgres({
        version: rds.AuroraPostgresEngineVersion.VER_16_3,
      }),
      defaultDatabaseName: dbName,
      vpc: props.vpc,
      securityGroups: [this.databaseSecurityGroup], // Attach the security group
      subnetGroup: subnetGroup,
      enableDataApi: true,
      writer: rds.ClusterInstance.serverlessV2(`${dbInstanceIdentifier}-writer`, { instanceIdentifier: `${dbInstanceIdentifier}-writer` }),
      readers: [rds.ClusterInstance.serverlessV2(`${dbInstanceIdentifier}-reader`, { instanceIdentifier: `${dbInstanceIdentifier}-reader`, scaleWithWriter: true }),],
      serverlessV2MinCapacity: 0,
      serverlessV2MaxCapacity: 2,
      backup: {
        retention: cdk.Duration.days(1),
        preferredWindow: '07:00-07:30',
      },
      cloudwatchLogsExports: ["postgresql"],
      cloudwatchLogsRetention: logs.RetentionDays.ONE_WEEK,
      clusterIdentifier: dbClusterIdentifier,
      copyTagsToSnapshot: true,
      credentials: rds.Credentials.fromSecret(dbAdminSecret), // Generate a secret for Aurora
      deletionProtection: false,
      iamAuthentication: false,
      instanceIdentifierBase: dbInstanceIdentifier,
      preferredMaintenanceWindow: "Sat:17:00-Sat:17:30",
      storageEncrypted: true, // Encrypt storage with a KMS-managed key
    });

    const DatabaseEndpointParameterIdentifier = `DatabaseEndpointParameter-${props.stagingName}`
    const DatabaseEndpointParameterName = `/${props.stagingName}/cness-aurora-db/endpoint`

    const DatabaseSecretArnParameterIdentifier = `DatabaseSecretArnParameter-${props.stagingName}`
    const DatabaseSecretArnParameterName = `/${props.stagingName}/cness-aurora-db/secret-arn`

    // Store Database Details in SSM Parameter Store
    new ssm.StringParameter(this, DatabaseEndpointParameterIdentifier, {
      parameterName: DatabaseEndpointParameterName,
      stringValue: this.databaseCluster.clusterEndpoint.hostname,
      description: `Aurora Database Endpoint of ${props.stagingName}`,
    });

    new ssm.StringParameter(this, DatabaseSecretArnParameterIdentifier, {
      parameterName: DatabaseSecretArnParameterName,
      stringValue: this.databaseCluster.secret?.secretArn || '',
      description: `Aurora Database Secret ARN of ${props.stagingName}`,
    });

    // Output the Database Details
    new cdk.CfnOutput(this, 'DatabaseEndpointOutput', {
      value: this.databaseCluster.clusterEndpoint.hostname,
      description: 'Aurora Database Endpoint',
    });

    new cdk.CfnOutput(this, 'DatabaseSecretArnOutput', {
      value: this.databaseCluster.secret?.secretArn || 'No secret created',
      description: 'Aurora Database Secret ARN',
    });
  }
}
