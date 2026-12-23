'use strict';
// @ts-check

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const STAGE_NAME = '.pluggy-migration-stage';
const BACKUP_NAME = '.pluggy-migration-backup';
const MANIFEST_NAME = 'pluggy-folder-migration.json';

function _sha256File(filePath) {
  return crypto.createHash('sha256')
    .update(fs.readFileSync(filePath))
    .digest('hex');
}

function inventoryTree(root) {
  const entries = [];
  if (!fs.existsSync(root)) return entries;

  function visit(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name))) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(absolute);
      } else if (entry.isFile()) {
        entries.push({
          relativePath: path.relative(root, absolute),
          size: fs.statSync(absolute).size,
          sha256: _sha256File(absolute),
        });
      }
    }
  }

  visit(root);
  return entries;
}

function _pathHash8(source) {
  return crypto.createHash('sha256').update(source).digest('hex').slice(0, 8);
}

function _sanitizeInstitution(name) {
  return name
    .replace(/[^a-zA-Z0-9À-ÿ ]/g, '')
    .replace(/\s+/g, '_')
    .slice(0, 60);
}

function _isWithin(baseDir, target) {
  const relative = path.relative(baseDir, target);
  return relative !== '' && !relative.startsWith(`..${path.sep}`) &&
    relative !== '..' && !path.isAbsolute(relative);
}

function _validateSource(baseDir, source) {
  if (typeof source !== 'string' || !source.trim()) {
    throw new Error('source de migração precisa ser um caminho relativo não vazio');
  }
  if (source !== path.normalize(source) || path.isAbsolute(source) || source === '.') {
    throw new Error(`source inválido no plano de migração: ${source}`);
  }
  const absolute = path.resolve(baseDir, source);
  if (!_isWithin(baseDir, absolute)) {
    throw new Error(`source escapa do diretório Open Finance: ${source}`);
  }
}

function _validatePlan(baseDir, migrationPlan) {
  if (
    !migrationPlan ||
    migrationPlan.version !== 1 ||
    !Array.isArray(migrationPlan.treeMappings) ||
    !Array.isArray(migrationPlan.aliasMappings)
  ) {
    throw new Error('plano de migração Pluggy inválido: versão 1 esperada');
  }

  const allSources = [];
  const canonicalPrefixes = new Set();
  for (const mapping of migrationPlan.treeMappings) {
    _validateSource(baseDir, mapping.source);
    if (
      typeof mapping.institutionName !== 'string' ||
      !_sanitizeInstitution(mapping.institutionName.trim())
    ) {
      throw new Error(`instituição inválida para ${mapping.source}`);
    }
    if (
      mapping.itemIdPrefix != null &&
      !/^[a-zA-Z0-9]{8}$/.test(mapping.itemIdPrefix)
    ) {
      throw new Error(`itemIdPrefix inválido para ${mapping.source}`);
    }
    if (mapping.canonical) {
      if (!mapping.itemIdPrefix) {
        throw new Error(`mapeamento canônico sem itemIdPrefix: ${mapping.source}`);
      }
      if (canonicalPrefixes.has(mapping.itemIdPrefix)) {
        throw new Error(`itemIdPrefix canônico duplicado: ${mapping.itemIdPrefix}`);
      }
      canonicalPrefixes.add(mapping.itemIdPrefix);
    }
    allSources.push(mapping.source);
  }

  for (const mapping of migrationPlan.aliasMappings) {
    _validateSource(baseDir, mapping.source);
    if (mapping.match !== 'sha256') {
      throw new Error(`alias precisa usar match sha256: ${mapping.source}`);
    }
    allSources.push(mapping.source);
  }

  const uniqueSources = new Set(allSources);
  if (uniqueSources.size !== allSources.length) {
    throw new Error('fontes duplicadas no plano de migração');
  }
  const sorted = [...uniqueSources].sort();
  for (let index = 0; index < sorted.length; index++) {
    for (let other = index + 1; other < sorted.length; other++) {
      if (sorted[other].startsWith(`${sorted[index]}${path.sep}`)) {
        throw new Error(
          `fontes sobrepostas no plano: ${sorted[index]} e ${sorted[other]}`,
        );
      }
    }
  }
}

function _connectionKey(mapping) {
  if (mapping.canonical && mapping.itemIdPrefix) return mapping.itemIdPrefix;
  const legacy = `legacy-${_pathHash8(mapping.source)}`;
  return mapping.itemIdPrefix
    ? `${mapping.itemIdPrefix}-${legacy}`
    : legacy;
}

function _sourceContains(relativePath, source) {
  return relativePath === source ||
    relativePath.startsWith(`${source}${path.sep}`);
}

function _unmappedRoots(baseDir, mappedSources) {
  const roots = new Set();
  for (const entry of inventoryTree(baseDir)) {
    const relativePath = entry.relativePath;
    const first = relativePath.split(path.sep)[0];
    if (
      !relativePath.includes(path.sep) ||
      first === STAGE_NAME ||
      first === BACKUP_NAME
    ) {
      continue;
    }
    if (mappedSources.some(source => _sourceContains(relativePath, source))) {
      continue;
    }
    const parts = relativePath.split(path.sep);
    roots.add(first.startsWith('.') && parts.length > 1
      ? path.join(first, parts[1])
      : first);
  }
  return [...roots].sort();
}

function _treeOperation(baseDir, mapping, entry) {
  const institutionDir = _sanitizeInstitution(mapping.institutionName.trim());
  const connectionKey = _connectionKey(mapping);
  return {
    source: mapping.source,
    sourcePath: path.join(baseDir, mapping.source, entry.relativePath),
    sourceRelativePath: path.join(mapping.source, entry.relativePath),
    destinationRelativePath: path.join(
      institutionDir,
      connectionKey,
      entry.relativePath,
    ),
    institutionDir,
    connectionKey,
    size: entry.size,
    sha256: entry.sha256,
  };
}

function auditMigration({ baseDir, migrationPlan }) {
  const root = path.resolve(baseDir);
  _validatePlan(root, migrationPlan);

  const plannedSources = [
    ...migrationPlan.treeMappings.map(mapping => mapping.source),
    ...migrationPlan.aliasMappings.map(mapping => mapping.source),
  ];
  const missingSources = plannedSources.filter(source => {
    try {
      return !fs.statSync(path.join(root, source)).isDirectory();
    } catch {
      return true;
    }
  }).sort();

  const operations = [];
  const connectionKeys = new Map();
  for (const mapping of migrationPlan.treeMappings) {
    const connectionKey = _connectionKey(mapping);
    const destinationKey = `${_sanitizeInstitution(mapping.institutionName)}::${connectionKey}`;
    const existing = connectionKeys.get(destinationKey);
    if (existing && existing !== mapping.source) {
      throw new Error(
        `chave de conexão duplicada para ${existing} e ${mapping.source}`,
      );
    }
    connectionKeys.set(destinationKey, mapping.source);
    for (const entry of inventoryTree(path.join(root, mapping.source))) {
      operations.push(_treeOperation(root, mapping, entry));
    }
  }
  operations.sort((a, b) =>
    a.destinationRelativePath.localeCompare(b.destinationRelativePath));

  const destinationPaths = new Map();
  for (const operation of operations) {
    const existing = destinationPaths.get(operation.destinationRelativePath);
    if (existing) {
      throw new Error(
        `destino duplicado: ${operation.destinationRelativePath} ` +
        `(${existing} e ${operation.sourceRelativePath})`,
      );
    }
    destinationPaths.set(
      operation.destinationRelativePath,
      operation.sourceRelativePath,
    );
  }

  const byHash = new Map();
  for (const operation of operations) {
    const key = `${operation.size}:${operation.sha256}`;
    const matches = byHash.get(key) ?? [];
    matches.push(operation);
    matches.sort((a, b) =>
      a.destinationRelativePath.localeCompare(b.destinationRelativePath));
    byHash.set(key, matches);
  }

  const aliases = [];
  const hashMismatches = [];
  let aliasFileCount = 0;
  for (const mapping of migrationPlan.aliasMappings) {
    for (const entry of inventoryTree(path.join(root, mapping.source))) {
      aliasFileCount++;
      const match = byHash.get(`${entry.size}:${entry.sha256}`)?.[0];
      if (!match) {
        hashMismatches.push({
          source: mapping.source,
          relativePath: entry.relativePath,
          size: entry.size,
          sha256: entry.sha256,
        });
        continue;
      }
      aliases.push({
        source: mapping.source,
        sourcePath: path.join(root, mapping.source, entry.relativePath),
        sourceRelativePath: path.join(mapping.source, entry.relativePath),
        relativePath: entry.relativePath,
        destinationRelativePath: match.destinationRelativePath,
        size: entry.size,
        sha256: entry.sha256,
      });
    }
  }
  aliases.sort((a, b) => a.sourceRelativePath.localeCompare(b.sourceRelativePath));
  hashMismatches.sort((a, b) =>
    a.source.localeCompare(b.source) ||
    a.relativePath.localeCompare(b.relativePath));

  const unmappedRoots = _unmappedRoots(root, plannedSources);
  const sourceFileCount = operations.length + aliasFileCount;
  const representedFileCount = operations.length + aliases.length;
  const safeToApply =
    missingSources.length === 0 &&
    unmappedRoots.length === 0 &&
    hashMismatches.length === 0 &&
    sourceFileCount === representedFileCount;

  return {
    safeToApply,
    operations,
    aliases,
    missingSources,
    unmappedRoots,
    hashMismatches,
    sourceFileCount,
    representedFileCount,
  };
}

function _planDigest(migrationPlan) {
  return crypto.createHash('sha256')
    .update(JSON.stringify(migrationPlan))
    .digest('hex');
}

function _ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
}

function _copyOperation(stageDir, operation) {
  const destination = path.join(stageDir, operation.destinationRelativePath);
  _ensurePrivateDir(path.dirname(destination));
  fs.copyFileSync(operation.sourcePath, destination);
  fs.chmodSync(destination, 0o600);
}

function _verifyFiles(root, entries) {
  for (const entry of entries) {
    const filePath = path.join(root, entry.destinationRelativePath);
    if (!fs.existsSync(filePath)) {
      throw new Error(`arquivo migrado ausente: ${entry.destinationRelativePath}`);
    }
    const stat = fs.statSync(filePath);
    if (stat.size !== entry.size || _sha256File(filePath) !== entry.sha256) {
      throw new Error(`hash migrado diverge: ${entry.destinationRelativePath}`);
    }
  }
}

function _manifestOperations(audit) {
  return audit.operations.map(operation => ({
    destinationRelativePath: operation.destinationRelativePath,
    size: operation.size,
    sha256: operation.sha256,
  }));
}

function _publishedManifest(baseDir) {
  const manifestPath = path.join(baseDir, MANIFEST_NAME);
  if (!fs.existsSync(manifestPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    throw new Error('manifesto publicado da migração está corrompido');
  }
}

function _alreadyApplied(baseDir, migrationPlan) {
  const manifest = _publishedManifest(baseDir);
  if (!manifest) return null;
  if (
    manifest.version !== 1 ||
    manifest.planSha256 !== _planDigest(migrationPlan) ||
    !Array.isArray(manifest.operations)
  ) {
    throw new Error('manifesto publicado não corresponde ao plano solicitado');
  }
  _verifyFiles(baseDir, manifest.operations);
  return {
    ...manifest.audit,
    safeToApply: true,
    alreadyApplied: true,
  };
}

function _pruneEmptyParents(startDir, boundary) {
  let current = startDir;
  while (_isWithin(boundary, current)) {
    if (!fs.existsSync(current) || fs.readdirSync(current).length > 0) return;
    fs.rmdirSync(current);
    current = path.dirname(current);
  }
}

function _removePublishedFiles(baseDir, operations) {
  const directories = new Set();
  for (const operation of operations) {
    const destination = path.join(baseDir, operation.destinationRelativePath);
    if (!fs.existsSync(destination)) continue;
    const stat = fs.statSync(destination);
    if (
      !stat.isFile() ||
      stat.size !== operation.size ||
      _sha256File(destination) !== operation.sha256
    ) {
      throw new Error(
        `recuperação recusou remover destino divergente: ` +
        operation.destinationRelativePath,
      );
    }
    fs.unlinkSync(destination);
    directories.add(path.dirname(destination));
  }
  for (const directory of [...directories].sort((a, b) => b.length - a.length)) {
    _pruneEmptyParents(directory, baseDir);
  }
}

function _readRecoveryManifest(baseDir) {
  for (const manifestPath of [
    path.join(baseDir, STAGE_NAME, MANIFEST_NAME),
    path.join(baseDir, BACKUP_NAME, MANIFEST_NAME),
    path.join(baseDir, MANIFEST_NAME),
  ]) {
    if (!fs.existsSync(manifestPath)) continue;
    try {
      return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    } catch {
      throw new Error(`manifesto de recuperação corrompido: ${manifestPath}`);
    }
  }
  return null;
}

function _restoreInterrupted(baseDir, migrationPlan) {
  const backupDir = path.join(baseDir, BACKUP_NAME);
  const stageDir = path.join(baseDir, STAGE_NAME);
  if (!fs.existsSync(backupDir)) {
    if (fs.existsSync(stageDir)) {
      fs.rmSync(stageDir, { recursive: true });
    }
    return;
  }

  const manifest = _readRecoveryManifest(baseDir);
  if (
    !manifest ||
    manifest.planSha256 !== _planDigest(migrationPlan) ||
    !Array.isArray(manifest.operations)
  ) {
    throw new Error('backup pendente sem manifesto de recuperação compatível');
  }

  _removePublishedFiles(baseDir, manifest.operations);
  const publishedPath = path.join(baseDir, MANIFEST_NAME);
  if (fs.existsSync(publishedPath)) fs.unlinkSync(publishedPath);

  const sources = [
    ...migrationPlan.treeMappings.map(mapping => mapping.source),
    ...migrationPlan.aliasMappings.map(mapping => mapping.source),
  ].sort((a, b) => b.length - a.length);
  for (const source of sources) {
    const saved = path.join(backupDir, source);
    if (!fs.existsSync(saved)) continue;
    const original = path.join(baseDir, source);
    if (fs.existsSync(original)) {
      throw new Error(`recuperação encontrou origem já existente: ${source}`);
    }
    _ensurePrivateDir(path.dirname(original));
    fs.renameSync(saved, original);
  }

  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.rmSync(backupDir, { recursive: true, force: true });
}

function _migrationManifest(migrationPlan, audit) {
  return {
    version: 1,
    appliedAt: new Date().toISOString(),
    planSha256: _planDigest(migrationPlan),
    migrationPlan,
    operations: _manifestOperations(audit),
    sourceInventory: [
      ...audit.operations.map(operation => ({
        relativePath: operation.sourceRelativePath,
        size: operation.size,
        sha256: operation.sha256,
      })),
      ...audit.aliases.map(alias => ({
        relativePath: alias.sourceRelativePath,
        size: alias.size,
        sha256: alias.sha256,
        representedBy: alias.destinationRelativePath,
      })),
    ],
    aliases: audit.aliases.map(alias => ({
      sourceRelativePath: alias.sourceRelativePath,
      destinationRelativePath: alias.destinationRelativePath,
      size: alias.size,
      sha256: alias.sha256,
    })),
    audit: {
      sourceFileCount: audit.sourceFileCount,
      representedFileCount: audit.representedFileCount,
      missingSources: audit.missingSources,
      unmappedRoots: audit.unmappedRoots,
      hashMismatches: audit.hashMismatches,
    },
  };
}

function applyMigration({
  baseDir,
  migrationPlan,
  assertDaemonStopped,
}) {
  const root = path.resolve(baseDir);
  if (
    typeof assertDaemonStopped !== 'function' ||
    assertDaemonStopped() !== true
  ) {
    throw new Error('daemon actualplus precisa estar parado para migrar pastas');
  }
  _validatePlan(root, migrationPlan);

  const applied = _alreadyApplied(root, migrationPlan);
  if (applied) {
    fs.rmSync(path.join(root, STAGE_NAME), { recursive: true, force: true });
    fs.rmSync(path.join(root, BACKUP_NAME), { recursive: true, force: true });
    return applied;
  }

  _restoreInterrupted(root, migrationPlan);
  const audit = auditMigration({ baseDir: root, migrationPlan });
  if (!audit.safeToApply) {
    throw new Error('auditoria bloqueou a migração Pluggy');
  }

  const stageDir = path.join(root, STAGE_NAME);
  const backupDir = path.join(root, BACKUP_NAME);
  _ensurePrivateDir(stageDir);
  let sourcesMoved = false;
  try {
    for (const operation of audit.operations) {
      _copyOperation(stageDir, operation);
    }
    const manifest = _migrationManifest(migrationPlan, audit);
    const stageManifest = path.join(stageDir, MANIFEST_NAME);
    fs.writeFileSync(stageManifest, JSON.stringify(manifest, null, 2));
    fs.chmodSync(stageManifest, 0o600);
    _verifyFiles(stageDir, manifest.operations);

    _ensurePrivateDir(backupDir);
    const backupManifest = path.join(backupDir, MANIFEST_NAME);
    fs.copyFileSync(stageManifest, backupManifest);
    fs.chmodSync(backupManifest, 0o600);

    const sources = [
      ...migrationPlan.treeMappings.map(mapping => mapping.source),
      ...migrationPlan.aliasMappings.map(mapping => mapping.source),
    ].sort((a, b) => b.length - a.length);
    for (const source of sources) {
      const original = path.join(root, source);
      if (!fs.existsSync(original)) continue;
      const saved = path.join(backupDir, source);
      _ensurePrivateDir(path.dirname(saved));
      fs.renameSync(original, saved);
      _pruneEmptyParents(path.dirname(original), root);
      sourcesMoved = true;
    }

    const institutionDirs = [...new Set(
      audit.operations.map(operation => operation.institutionDir),
    )].sort();
    for (const institutionDir of institutionDirs) {
      const staged = path.join(stageDir, institutionDir);
      if (!fs.existsSync(staged)) continue;
      const published = path.join(root, institutionDir);
      if (fs.existsSync(published)) {
        throw new Error(`destino institucional já existe: ${institutionDir}`);
      }
      fs.renameSync(staged, published);
    }
    fs.renameSync(stageManifest, path.join(root, MANIFEST_NAME));
    _verifyFiles(root, manifest.operations);

    fs.rmSync(backupDir, { recursive: true });
    fs.rmSync(stageDir, { recursive: true });
    return {
      ...audit,
      alreadyApplied: false,
    };
  } catch (error) {
    if (!sourcesMoved) {
      fs.rmSync(stageDir, { recursive: true, force: true });
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
    throw error;
  }
}

module.exports = {
  inventoryTree,
  auditMigration,
  applyMigration,
  _pathHash8,
};
