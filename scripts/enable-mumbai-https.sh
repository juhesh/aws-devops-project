#!/usr/bin/env bash
set -euo pipefail

REGION="ap-south-1"
ALB_ARN="arn:aws:elasticloadbalancing:ap-south-1:726030660275:loadbalancer/app/mumbai-mumba-AXO5CIWLivY8/f819e4cbf3f1aa5b"
TG_ARN="arn:aws:elasticloadbalancing:ap-south-1:726030660275:targetgroup/mumbai-mumba-ECVHRBBJRL4V/eab05fe753abf6e0"
CERT_ARN="${MUMBAI_CERT_ARN:-arn:aws:acm:ap-south-1:726030660275:certificate/2c2f82dd-01f3-4023-a016-3e1c61ae02bd}"

echo "Waiting for ACM certificate to be ISSUED..."
for i in $(seq 1 60); do
  STATUS=$(aws acm describe-certificate --certificate-arn "$CERT_ARN" --region "$REGION" --query 'Certificate.Status' --output text)
  if [ "$STATUS" = "ISSUED" ]; then
    echo "Certificate issued."
    break
  fi
  if [ "$i" -eq 60 ]; then
    echo "Certificate still $STATUS. Add DNS validation CNAME for mumbaiapi.cness.io, then re-run."
    aws acm describe-certificate --certificate-arn "$CERT_ARN" --region "$REGION" \
      --query 'Certificate.DomainValidationOptions[0].ResourceRecord' --output table
    exit 1
  fi
  sleep 10
done

HTTPS_LISTENER=$(aws elbv2 describe-listeners --load-balancer-arn "$ALB_ARN" --region "$REGION" \
  --query "Listeners[?Port==\`443\`].ListenerArn | [0]" --output text)

if [ "$HTTPS_LISTENER" = "None" ] || [ -z "$HTTPS_LISTENER" ]; then
  echo "Creating HTTPS listener on port 443..."
  aws elbv2 create-listener \
    --load-balancer-arn "$ALB_ARN" \
    --protocol HTTPS \
    --port 443 \
    --certificates "CertificateArn=$CERT_ARN" \
    --default-actions "Type=forward,TargetGroupArn=$TG_ARN" \
    --region "$REGION" >/dev/null
else
  echo "HTTPS listener already exists."
fi

HTTP_LISTENER=$(aws elbv2 describe-listeners --load-balancer-arn "$ALB_ARN" --region "$REGION" \
  --query "Listeners[?Port==\`80\`].ListenerArn | [0]" --output text)

echo "Redirecting HTTP to HTTPS..."
aws elbv2 modify-listener \
  --listener-arn "$HTTP_LISTENER" \
  --default-actions 'Type=redirect,RedirectConfig={Protocol=HTTPS,Port=443,StatusCode=HTTP_301}' \
  --region "$REGION" >/dev/null

ALB_DNS=$(aws elbv2 describe-load-balancers --load-balancer-arns "$ALB_ARN" --region "$REGION" --query 'LoadBalancers[0].DNSName' --output text)
echo "HTTPS enabled. Test: curl -k https://${ALB_DNS}/get/welcome"
echo "After DNS: curl https://mumbaiapi.cness.io/get/welcome"
