import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as ssm from 'aws-cdk-lib/aws-ssm'

interface KmsStackProps extends cdk.StackProps {
  serviceName: string; // List of service names to create ECR repositories for
}

export class KmsStack extends cdk.Stack {
  public readonly kmsKey: kms.Key;

  constructor(scope: Construct, id: string, props: KmsStackProps) {
    super(scope, id, props);

    // Step 1: Create an IAM Role for KMS Key Administration
    const kmsAdminRole = new iam.Role(this, 'KmsAdminRole', {
      assumedBy: new iam.AccountPrincipal(this.account),
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('AWSKeyManagementServicePowerUser')],
      roleName: `Cness${props.serviceName}KmsAdminRole`,
    });

    // Step 2: Define the KMS Key
    this.kmsKey = new kms.Key(this, 'KmsKey', {
      enableKeyRotation: true,
      alias: `cness/${props.serviceName.toLowerCase()}/kmsKey`,
      policy: new iam.PolicyDocument({
        statements: [
          // Allow IAM role and root account to administer the key
          new iam.PolicyStatement({
            sid: 'AllowKeyAdministration',
            effect: iam.Effect.ALLOW,
            principals: [
              new iam.ArnPrincipal(kmsAdminRole.roleArn),
              new iam.AccountRootPrincipal(),
            ],
            actions: ['kms:*'],
            resources: ['*'],
          }),
          // Allow S3 and CloudFront to use the key
          new iam.PolicyStatement({
            sid: 'AllowS3AndCloudFrontAccess',
            effect: iam.Effect.ALLOW,
            principals: [new iam.ServicePrincipal('cloudfront.amazonaws.com')],
            actions: [
              'kms:Encrypt',
              'kms:Decrypt',
              'kms:ReEncrypt',
              'kms:GenerateDataKey',
              'kms:DescribeKey',
            ],
            resources: ['*'],
            conditions: {
              StringEquals: {
                'kms:CallerAccount': this.account,
                'kms:ViaService': `s3.${this.region}.amazonaws.com`,
              },
            },
          }),
        ],
      }),
    });

    // Store the KMS Key ARN in SSM Parameter Store
    new ssm.StringParameter(this, 'KmsKeyArnParameter', {
      parameterName: `/kms-${props.serviceName.toLowerCase()}/key-arn`, // SSM parameter name
      stringValue: this.kmsKey.keyArn, // Store the KMS key ARN
      description: 'The ARN of the KMS key',
    });
  }
}