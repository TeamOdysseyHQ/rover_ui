"""Keep publishable run metrics/configurations without large per-frame arrays."""
import json
from pathlib import Path

folder = Path(__file__).resolve().parents[2] / 'docs/camera-benchmarks'
sources = ['matrix-optical-480p-720p.json', 'matrix-optical-240p-repeat-480p.json']
output = []
for name in sources:
    result = json.loads((folder / name).read_text())
    result['source_file'] = name
    for run in result['runs']:
        run['sample_count'] = len(run.pop('samples', []))
    output.append(result)
(folder / 'results-summary.json').write_text(json.dumps(output, indent=2) + '\n')
