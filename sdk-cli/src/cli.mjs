#!/usr/bin/env node
import manifest from '../package.json' with { type: 'json' };
import { managers } from './manager.mjs';
import { heading } from './terminal.mjs';

if (process.argv.length === 3 && ['--version', '-V'].includes(process.argv[2])) {
  console.log(manifest.version);
  process.exit(0);
}

const { Command, Option } = await import('commander');
const program = new Command()
  .name('errtap').version(manifest.version)
  .description('Connect an app, upload source maps and mark deployments.')
  .addHelpText('beforeAll', heading + '\n')
  .showHelpAfterError()
  .addHelpText('after', '\nStart with errtap init, or run errtap init --help for automation flags.');

function setup(name, description) {
  return program.command(name).description(description)
    .addOption(new Option('--platform <name>', 'override detection').choices(['next', 'vite', 'node', 'expo']))
    .option('--sourcemaps', 'enable source maps and request map access during browser login')
    .option('--no-sourcemaps', 'skip map configuration')
    .option('--no-wizard', 'skip terminal questions')
    .option('--no-open', 'show the browser address without launching it')
    .option('--replace', 'allow updating an existing DSN in .env.local')
    .option('--dry-run', 'preview files without connecting, writing or installing');
}

function managerOptions(command) {
  return command
    .addOption(new Option('--package-manager <name>', 'override packageManager and lockfile detection').choices(managers))
    .option('--install', 'install dependencies with the selected manager')
    .option('--no-install', 'leave installation to your package manager');
}

managerOptions(program.command('upgrade').description('Upgrade existing ErrTap SDKs and preserve application code'))
  .option('--sourcemaps', 'configure Next.js server source maps and reuse existing uploads')
  .option('--no-sourcemaps', 'leave build settings and scripts unchanged')
  .option('--no-wizard', 'skip terminal questions')
  .option('--dry-run', 'look up SDK releases and preview changes without writing or installing')
  .action(async options => (await import('./init.mjs')).init({ ...options, upgrade: true }));

managerOptions(setup('init', 'Set up an application with the guided wizard'))
  .option('--entry <file>', 'import the SDK before this application entry')
  .option('--dsn <url>', 'use a public project DSN')
  .addOption(new Option('--browser', 'connect a project in your browser').conflicts('dsn'))
  .action(async options => (await import('./init.mjs')).init(options));

setup('login', 'Connect in the browser and update only local credentials')
  .action(async options => (await import('./init.mjs')).init({ ...options, login: true, browser: true }));

function project(command) {
  return command.option('--dsn <url>', 'project DSN (default ERRTAP_DSN)')
    .option('--release <version>', 'match the release sent by your SDK');
}

project(program.command('doctor').description('Check credentials and optionally require maps for a release'))
  .action(async values => {
    const { configuration, connect } = await import('./connection.mjs');
    const config = configuration({ ...values, useLocal: true });
    const { release, token } = config;
    const result = await connect(config, Boolean(values.release), true);
    console.log('DSN verified for project %d. No events sent.', result.project);
    console.log(token ? 'Upload token verified for the same project.' : 'Upload token absent. Only the DSN was checked.');
    if (release && token) {
      if (!Number.isSafeInteger(result.maps) || result.maps < 0) throw new Error('Missing map count in API response.');
      console.log('%d %s stored for %s.', result.maps, result.maps === 1 ? 'map' : 'maps', release);
      if (!result.maps && values.release) throw new Error('No maps found for the requested release.');
    }
  });

project(program.command('sourcemaps').description('Manage source maps').command('upload <path>')
  .description('Upload a build directory or a single .map file')
  .option('--bundle <name>', 'runtime filename for a single map')
  .option('--delete', 'remove public directory maps after successful upload')
  .option('--dry-run', 'validate and list files without uploading or deleting')
  .addOption(new Option('--platform <name>', 'check the browser build settings').choices(['next', 'vite'])))
  .action(async (path, options) => {
    const [{ configuration }, { uploadMaps }] = await Promise.all([import('./connection.mjs'), import('./maps.mjs')]);
    await uploadMaps(path, options, configuration({ ...options, useLocal: !options.dryRun }));
  });

project(program.command('releases').description('Manage releases').command('deploy')
  .description('Mark a deployment using a CI upload token')
  .option('--environment <name>', 'deployment environment')
  .option('--deployment-id <id>', 'unique CI deployment identifier'))
  .action(async values => {
    const { configuration, connect } = await import('./connection.mjs');
    const config = configuration(values);
    const { release } = config;
    const environment = values.environment || process.env.ERRTAP_ENVIRONMENT;
    const deploymentId = values.deploymentId || process.env.DEPLOYMENT_ID;
    if (!environment?.trim() || environment.length > 100 || !release) throw new Error('Specify --environment and --release.');
    if (deploymentId && !/^[A-Za-z0-9._:-]{1,160}$/.test(deploymentId)) throw new Error('Invalid deployment ID.');
    const { project, upload } = await connect(config, true);
    const result = await upload('release', { version: release, environment, deploymentId });
    if (result?.version !== release || result?.environment !== environment) throw new Error('Unexpected deployment receipt.');
    console.log('Marked %s deployed to %s in project %d.', release, environment, project);
  });

if (process.argv.length === 2) {
  if (!process.stdin.isTTY || !process.stdout.isTTY || process.env.CI) program.help();
  process.argv.push('init');
}
program.parseAsync().catch(error => {
  console.error('[errtap] %s', error.message);
  process.exitCode = 1;
});
