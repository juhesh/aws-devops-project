import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ssm from 'aws-cdk-lib/aws-ssm';

interface NetworkStackProps extends cdk.StackProps {
    stagingName: string;
}

export class NetworkStack extends cdk.Stack {
    public readonly vpc: ec2.Vpc;

    constructor(scope: Construct, id: string, props: NetworkStackProps) {
        super(scope, id, props);

        const vpcName = `vpc_cness_${props.stagingName}`
        const publicSubnetName = `CnessPublicSubnet_${props.stagingName}`
        const privateSubnetName = `CnessPrivateSubnet_${props.stagingName}`
        
        const privateSubnetsParameterName = `PrivateSubnetsParameter_${props.stagingName}`
        const privateSubnetsParameterPath = `/${props.stagingName}/cness-network/subnets/private`
        const privateSubnetsParameterDesc = `Private Subnet IDs of ${props.stagingName}`

        const publicSubnetsParameterName = `PublicSubnetsParameter_${props.stagingName}`
        const publicSubnetsParameterPath = `/${props.stagingName}/cness-network/subnets/public`
        const publicSubnetsParameterDesc = `Public Subnet IDs of ${props.stagingName}`
        
        const vpcIdParameterName = `VpcIdParameter_${props.stagingName}`
        const vpcIdParameterPath = `/${props.stagingName}/cness-network/vpc/id`
        const vpcIdParameterDesc = `VPC ID of ${props.stagingName}`

        // Create a VPC with Public and Private Subnets
        this.vpc = new ec2.Vpc(this, vpcName, {
            maxAzs: 3,
            natGateways: 1,
            subnetConfiguration: [
                {
                    name: publicSubnetName,
                    subnetType: ec2.SubnetType.PUBLIC,
                    cidrMask: 24,
                },
                {
                    name: privateSubnetName,
                    subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
                    cidrMask: 24,
                },
            ],
        });

        // Save Subnet IDs to SSM Parameter Store
        const privateSubnets = this.vpc.selectSubnets({ subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS }).subnetIds;
        const publicSubnets = this.vpc.selectSubnets({ subnetType: ec2.SubnetType.PUBLIC }).subnetIds;

        new ssm.StringParameter(this, privateSubnetsParameterName, {
            parameterName: privateSubnetsParameterPath,
            stringValue: privateSubnets.join(','),
            description: privateSubnetsParameterDesc,
        });

        new ssm.StringParameter(this, publicSubnetsParameterName, {
            parameterName: publicSubnetsParameterPath,
            stringValue: publicSubnets.join(','),
            description: publicSubnetsParameterDesc,
        });

        // Store the VPC ID in SSM Parameter Store
        new ssm.StringParameter(this, vpcIdParameterName, {
            parameterName: vpcIdParameterPath,
            stringValue: this.vpc.vpcId,
            description: vpcIdParameterDesc,
        });

        // Output VPC and Security Group Information
        new cdk.CfnOutput(this, 'VpcIdOutput', {
            value: this.vpc.vpcId,
            description: `The VPC ID of ${props.stagingName}`,
        });
    }
}