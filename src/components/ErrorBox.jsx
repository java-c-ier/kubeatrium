import { CircleAlert } from 'lucide-react';

// The one problem people usually fix themselves, with commands to copy.
const METRICS_HINT = 'Usage needs metrics-server. On EKS add it with `aws eks create-addon --cluster-name <name> --addon-name metrics-server`, elsewhere `kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml`. Everything else works without it.';

export default function ErrorBox({ error }) {
  if (!error) return null;
  const hint = /metrics-server is not installed/.test(error.message) && METRICS_HINT;
  return (
    <div className="error-box">
      <CircleAlert size={15} />
      <div>
        <div>{error.message}</div>
        {hint && <div className="error-hint">{hint}</div>}
      </div>
    </div>
  );
}
