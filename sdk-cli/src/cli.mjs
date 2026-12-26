#!/usr/bin/env node
import manifest from '../package.json' with { type: 'json' };
import { managers } from './manager.mjs';
import { bold, dim, fail, helpHeading, interactive, pink, ui } from './terminal.mjs';

if (process.argv.length === 3 && ['--version', '-V'].includes(process.argv[2])) {
  console.log(manifest.version);
  process.exit(0);
}

const { Argument, Command, Option } = await import('commander');
const program = new Command()
  .name('errtap').version(manifest.version)
  .description('Connect an app, upload source maps and mark deployments.')
  .addHelpText('beforeAll', helpHeading)
  .configureHelp({
    styleTitle: bold,
    styleCommandText: pink,
    styleSubcommandTerm: pink,
    styleOptionTerm: pink,
    styleSubcommandDescription: dim,
    styleOptionDescription: dim,
  })
  .configureOutput({ outputError: text => fail(new Error(text.replace(/^error: /, '').trim())) })
  .showSuggestionAfterError()
  .addHelpText('after', '\nRun errtap on its own for a guided menu, or errtap <command> --help for automation flags.');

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

program.commandsGroup('Set up');
managerOptions(setup('init', 'Set up an application with the guided wizard'))
  .option('--entry <file>', 'import the SDK before this application entry')
  .option('--dsn <url>', 'use a public project DSN')
  .addOption(new Option('--browser', 'connect a project in your browser').conflicts('dsn'))
  .action(async options => (await import('./init.mjs')).init({ ...options, home: fromHome }));

managerOptions(program.command('upgrade').description('Upgrade existing ErrTap SDKs and preserve application code'))
  .option('--sourcemaps', 'configure Next.js server source maps and reuse existing uploads')
  .option('--no-sourcemaps', 'leave build settings and scripts unchanged')
  .option('--no-wizard', 'skip terminal questions')
  .option('--dry-run', 'look up SDK releases and preview changes without writing or installing')
  .action(async options => (await import('./init.mjs')).init({ ...options, upgrade: true, home: fromHome }));

setup('login', 'Connect in the browser and update only local credentials')
  .action(async options => (await import('./init.mjs')).init({ ...options, login: true, browser: true }));

program.command('logout').description('Forget the upload credential saved on this machine')
  .option('--dsn <url>', 'project DSN (default ERRTAP_DSN)')
  .action(async values => (await import('./checks.mjs')).logout(values));

program.commandsGroup('Check');
program.command('status').description('Show how this app is set up, without network requests')
  .option('--json', 'print machine-readable output')
  .action(async values => (await import('./checks.mjs')).status(values));

function project(command) {
  return command.option('--dsn <url>', 'project DSN (default ERRTAP_DSN)')
    .option('--release <version>', 'match the release sent by your SDK');
}

project(program.command('doctor').description('Check the SDK, credentials and optionally maps for a release'))
  .option('--json', 'print machine-readable output')
  .action(async values => (await import('./checks.mjs')).doctor(values));

project(program.command('test').description('Send one test error to confirm events arrive'))
  .option('--environment <name>', 'environment for the test error', 'development')
  .option('-y, --yes', 'send without asking')
  .action(async values => (await import('./checks.mjs')).test(values, interactive ? ui : null));

program.commandsGroup('Ship');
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
    const { intro, item, outro, spin } = await import('./terminal.mjs');
    intro('Deployment · ' + release);
    const { project, result } = await spin('Recording deployment', async () => {
      const { project, upload } = await connect(config, true);
      return { project, result: await upload('release', { version: release, environment, deploymentId }) };
    });
    if (result?.version !== release || result?.environment !== environment) throw new Error('Unexpected deployment receipt.');
    item('ok', 'Marked ' + release + ' deployed to ' + environment);
    outro('Release health is tracking it in project ' + project + '.');
  });

program.commandsGroup('Help').helpCommand('help [command]', 'Show help for a command');
const pages = { dashboard: '', docs: 'https://docs.errtap.com' };
program.command('open').description('Open the dashboard or documentation')
  .addArgument(new Argument('[page]', 'page to open').choices(Object.keys(pages)).default('dashboard'))
  .action(async page => {
    const { dashboard, launch } = await import('./pair.mjs');
    const url = pages[page] || dashboard().app;
    console.log('Opening ' + url);
    launch(url);
  });

let fromHome = false;
async function main() {
  if (process.argv.length === 2) {
    if (!interactive) program.help();
    fromHome = true;
    process.argv.push(...await (await import('./home.mjs')).home());
  }
  await program.parseAsync();
}
main().catch(error => { process.exitCode = fail(error); });
