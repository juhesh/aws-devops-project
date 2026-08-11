import * as cdk from 'aws-cdk-lib';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';

interface EnvToSSMStackProps extends cdk.StackProps {
  envFilePath: string;  // Path to the environment file
  serviceName: string;    // Namespace for SSM parameter storage
  stagingName: string;
}

export class EnvToSSMStack extends cdk.Stack {
  constructor(scope: cdk.App, id: string, props: EnvToSSMStackProps) {
    super(scope, id, props);

    // Validate that the environment file path is provided
    if (!fs.existsSync(props.envFilePath)) {
      throw new Error(`.env file not found at path: ${props.envFilePath}`);
    }

    // Load the .env file
    const envVariables = dotenv.parse(fs.readFileSync(props.envFilePath));

    
    const paramPath = `/${props.stagingName}/cness-env/${props.serviceName}/`;

    // Step 3: Iterate over the environment variables and create SSM parameters
    Object.entries(envVariables).forEach(([key, value]) => {
      new ssm.StringParameter(this, `Parameter${key}`, {
        parameterName: `${paramPath}${key}`, // Full parameter name (e.g., "bg-env/xxxxx/KEY")
        stringValue: value, // The value from the .env file
        description: `Environment variable ${key} for ${props.serviceName}`,
      });
    });

    // Optional: Output a success message
    new cdk.CfnOutput(this, 'SSMUploadStatus', {
      value: `Successfully uploaded environment variables to SSM under namespace ${paramPath}`,
    });
  }
}