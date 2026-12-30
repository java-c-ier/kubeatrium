import { CircleAlert } from 'lucide-react';

// The one problem people usually fix themselves, with commands to copy.
const NO_METRICS = "CPU and memory usage can't be shown, because metrics-server isn't running in this cluster.";
const METRICS_HINT = 'Everything else works without it. To install it, run `kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml`, or on AWS EKS `aws eks create-addon --cluster-name <name> --addon-name metrics-server`.';

export default function ErrorBox({ error }) {
  if (!error) return null;
  const noMetrics = /metrics-server is not installed/.test(error.message);
  return (
    <div className="error-box">
      <CircleAlert size={15} />
      <div>
        <div>{noMetrics ? NO_METRICS : error.message}</div>
        {noMetrics && <div className="error-hint">{METRICS_HINT}</div>}
      </div>
    </div>
  );
}
