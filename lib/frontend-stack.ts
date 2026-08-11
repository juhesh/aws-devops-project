import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as ssm from 'aws-cdk-lib/aws-ssm';

interface FrontendStackProps extends cdk.StackProps {
  serviceName: string; // List of service names to create ECR repositories for
  kmsKeyARN: string; 
}

export class FrontendStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: FrontendStackProps) {
    super(scope, id, props);

    // Step 2: Import the KMS Key using the ARN
    const kmsKey = kms.Key.fromKeyArn(this, 'ImportedKmsKey', props.kmsKeyARN);

    // Step 1: Create an S3 Bucket for static files
    const bucket = new s3.Bucket(this, 'FrontendBucket', {
      bucketName: `bk-${props.serviceName.toLowerCase()}-frontend`,
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: kmsKey,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, // Ensure no public access
    });

    // Step 3: Grant the OAI access to the S3 bucket
    bucket.addToResourcePolicy(
      new iam.PolicyStatement({
        actions: ['s3:GetObject'],
        resources: [`${bucket.bucketArn}/*`],
        principals: [new iam.ServicePrincipal('cloudfront.amazonaws.com')],
      })
    );

    // Step 4: Create a CloudFront Distribution
    const distribution = new cloudfront.Distribution(this, 'FrontendDistribution', {
      defaultBehavior: {
        origin: new origins.S3Origin(bucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
      },
      defaultRootObject: 'index.html', // Default root object (e.g., index.html)
      comment: 'CloudFront distribution for frontend bucket',
    });

    // Step 5: Add KMS permissions for CloudFront
    kmsKey.addToResourcePolicy(
      new iam.PolicyStatement({
        actions: ['kms:Decrypt', 'kms:GenerateDataKey'],
        principals: [new iam.ServicePrincipal('cloudfront.amazonaws.com')],
        resources: ['*'],
        conditions: {
          StringEquals: {
            'kms:ViaService': `s3.${this.region}.amazonaws.com`,
            'kms:CallerAccount': this.account,
          },
        },
      })
    );

    // Step 6: Output the CloudFront distribution URL
    new cdk.CfnOutput(this, 'CloudFrontURL', {
      value: distribution.distributionDomainName,
      description: 'The CloudFront distribution URL',
    });
  }
}