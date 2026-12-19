'use strict';
// C-007: the courier's signed reports (docs/contract/report-2.md, 1.0). One writer per installation: the Engine's
// report writer as this repository adapted it (vendor/engine/exchange-report-writer.cjs), with no event feed (feedId
// and epoch null), the courier's version as engineVersion, and the pairing key in DPAPI (src/machine/keystore.js).
// The leaf is `From Engine/<installationId>` (its name is the installation id, E7); the writer makes its `reports/`.
// Its state (counter.json, memory.json, pairing.dpapi.json) is in the courier's own folder, under Reports.
const path = require('path');
const { createExchangeReportWriter } = require('../../vendor/engine/exchange-report-writer.cjs');
const { dpapiKeyStore } = require('./keystore.js');

const STATE_DIR = 'Reports';

function courierVersion() { return require('../../package.json').version; }

// leaf: the installation's folder through Drive for desktop. dir: the courier's folder (settings.settingsDir).
// trusted: the writer's injectable clock, ids and timers; `keyStore` replaces DPAPI only in tests.
function createReports({ leaf, dir, version = courierVersion(), env = process.env, trusted = {} }) {
  const stateDirectory = path.join(dir, STATE_DIR);
  const keyStore = trusted.keyStore || dpapiKeyStore({ dir: stateDirectory, env });
  return createExchangeReportWriter({ folder: leaf, stateDirectory, feedId: null, epoch: null, engineVersion: version },
    { ...trusted, keyStore });
}

module.exports = { createReports, courierVersion, STATE_DIR };
