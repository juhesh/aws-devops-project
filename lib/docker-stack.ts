import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as ecr from 'aws-cdk-lib/aws-ecr';

interface DockerStackProps extends cdk.StackProps {
  serviceName: string; // List of service names to create ECR repositories for
  stagingName: string;
}

export class DockerStack extends cdk.Stack {
  public readonly ecrRepos: { [key: string]: ecr.Repository } = {};

  constructor(scope: Construct, id: string, props: DockerStackProps) {
    super(scope, id, props);

    // Create ECR repositories for each service name provided
    
    const repo = new ecr.Repository(this, `${props.serviceName}Repository`, {
      repositoryName: `${props.stagingName.toLowerCase()}-cness-${props.serviceName.toLowerCase()}-repo`,
    });

    this.ecrRepos[props.serviceName] = repo;

    new cdk.CfnOutput(this, `${props.serviceName}RepositoryUri`, {
      value: repo.repositoryUri,
      description: `The URI of the ECR repository for the ${props.serviceName} backend service`,
    });
  }
}