import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const desktopRoot = path.resolve(__dirname, '..');
const specTemplatePath = path.join(
  desktopRoot,
  'node_modules',
  'electron-installer-redhat',
  'resources',
  'spec.ejs',
);

const oldLine = "cp <%= process.platform === 'darwin' ? '-R' : '-r' %> usr/* %{buildroot}/usr/";
const newLine =
  "cp <%= process.platform === 'darwin' ? '-R' : '-r' %> %{_topdir}/BUILD/usr/* %{buildroot}/usr/";
const permissionLine =
  "find %{buildroot}/usr -type d -exec chmod 0755 {} +";
const executablePermissionLine =
  "find %{buildroot}/usr -type f -perm /0100 -exec chmod 0755 {} +";
const regularFilePermissionLine =
  "find %{buildroot}/usr -type f ! -perm /0100 -exec chmod 0644 {} +";

if (!fs.existsSync(specTemplatePath)) {
  throw new Error(`electron-installer-redhat spec template is missing: ${specTemplatePath}`);
}

let source = fs.readFileSync(specTemplatePath, 'utf8');
let patched = false;

if (!source.includes(newLine)) {
  if (!source.includes(oldLine)) {
    throw new Error('electron-installer-redhat spec template did not match the expected RPM copy line.');
  }

  source = source.replace(oldLine, newLine);
  patched = true;
}

if (!source.includes(permissionLine)) {
  source = source.replace(`${newLine}\n`, `${newLine}\n${permissionLine}\n`);
  patched = true;
}

if (!source.includes(executablePermissionLine)) {
  source = source.replace(`${permissionLine}\n`, `${permissionLine}\n${executablePermissionLine}\n`);
  patched = true;
}

if (!source.includes(regularFilePermissionLine)) {
  source = source.replace(
    `${executablePermissionLine}\n`,
    `${executablePermissionLine}\n${regularFilePermissionLine}\n`,
  );
  patched = true;
}

if (!patched) {
  process.stdout.write('electron-installer-redhat RPM template is already patched.\n');
  process.exit(0);
}

fs.writeFileSync(specTemplatePath, source, 'utf8');
process.stdout.write('Patched electron-installer-redhat RPM template for RPM 6 and directory modes.\n');
