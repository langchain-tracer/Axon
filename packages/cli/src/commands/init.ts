import chalk from 'chalk';
import ora from 'ora';
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { getProjectRoot } from '../utils/paths.js';

interface InitOptions {
  project: string;
  autoStart: boolean;
}

export async function initProject(options: InitOptions) {
  const spinner = ora('Initializing Axon in your project...').start();

  try {
    const projectRoot = getProjectRoot();
    if (!projectRoot) {
      spinner.fail('Could not find project root. Make sure you\'re in a valid project directory.');
      return;
    }

    // Create .axon-ai directory
    const agentTraceDir = join(projectRoot, '.axon-ai');
    if (!existsSync(agentTraceDir)) {
      mkdirSync(agentTraceDir, { recursive: true });
    }

    // Create config file
    const configPath = join(agentTraceDir, 'config.json');
    const config = {
      project: options.project,
      version: '1.0.0',
      initialized: new Date().toISOString(),
      port: 4000,
      host: 'localhost'
    };

    writeFileSync(configPath, JSON.stringify(config, null, 2));

    // Create example integration file
    const examplePath = join(agentTraceDir, 'example-integration.js');
    const exampleCode = `// Example: How to send traces to Axon
//
// Axon is OTLP-native — point any standard OpenTelemetry instrumentation at
// its ingest endpoint and traces show up in the dashboard automatically.
// No Axon-specific SDK required.

// Option 1: OpenLLMetry (auto-instruments LangChain / OpenAI / Anthropic / LlamaIndex)
import * as traceloop from '@traceloop/node-server-sdk';

traceloop.initialize({
  baseUrl: 'http://localhost:4000',
});

// Now use LangChain, the OpenAI SDK, etc. as you normally would —
// traces appear in the Axon dashboard as your agent runs.

// Option 2: a raw OpenTelemetry SDK
// Set OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4000 and configure an
// OTLP HTTP/JSON or HTTP/protobuf exporter as usual.

console.log('Axon integration example created!');
console.log('Edit this file to match your agent setup.');
console.log('Make sure to start the dashboard with: axon-ai start');
`;

    writeFileSync(examplePath, exampleCode);

    // Create package.json script
    const packageJsonPath = join(projectRoot, 'package.json');
    if (existsSync(packageJsonPath)) {
      const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
      
      if (!packageJson.scripts) {
        packageJson.scripts = {};
      }

      packageJson.scripts['axon-ai:start'] = 'axon-ai start';
      packageJson.scripts['axon-ai:status'] = 'axon-ai status';
      packageJson.scripts['axon-ai:stop'] = 'axon-ai stop';

      writeFileSync(packageJsonPath, JSON.stringify(packageJson, null, 2));
    }

    spinner.succeed('Axon initialized successfully!');

    console.log(chalk.green('\n✅ Axon has been initialized in your project!'));
    console.log(chalk.blue(`📁 Project: ${options.project}`));
    console.log(chalk.blue(`📄 Config: ${configPath}`));
    console.log(chalk.blue(`📝 Example: ${examplePath}`));

    console.log(chalk.yellow('\n📋 Next steps:'));
    console.log(chalk.gray('1. Point OpenTelemetry instrumentation at Axon (see example file)'));
    console.log(chalk.gray('2. Start the dashboard: axon-ai start'));
    console.log(chalk.gray('3. Run your agents and watch them in real-time!'));

    if (options.autoStart) {
      console.log(chalk.yellow('\n🚀 Auto-starting dashboard...'));
      const { startDashboard } = await import('./start.js');
      await startDashboard({
        port: '4000',
        open: true,
        project: options.project
      });
    }

  } catch (error) {
    spinner.fail('Failed to initialize Axon');
    throw error;
  }
}
