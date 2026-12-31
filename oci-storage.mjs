// OCI Storage using Pre-Authenticated Request (PAR) URLs
// No OCI SDK required - uses standard HTTP requests

function getPARUrl() {
  return process.env.OCI_PAR_URL;
}

function getPARFolder() {
  return process.env.OCI_PAR_FOLDER || '';
}

function isConfigured() {
  return !!getPARUrl();
}

function getUrl(filename) {
  const baseUrl = getPARUrl().replace(/\/$/, '');
  return `${baseUrl}${getPARFolder()}/${filename}`;
}

async function ensureFolder() {
  if (!isConfigured()) {
    throw new Error('OCI PAR URL not configured');
  }

  const folder = getPARFolder();

  // If no folder specified, nothing to create
  if (!folder) {
    // Ensure manifest exists
    try {
      await loadJson('.manifest.json');
    } catch (err) {
      // Create initial manifest
      await updateManifest([]);
    }
    return { success: true, folder: '', exists: true, created: false };
  }

  // Create folder by uploading a placeholder file
  try {
    const placeholderUrl = getUrl('.folder-placeholder');
    const response = await fetch(placeholderUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/x-directory',
      },
      body: '',
    });

    if (response.ok || response.status === 409) {
      // Ensure manifest exists
      try {
        await loadJson('.manifest.json');
      } catch (err) {
        await updateManifest([]);
      }
      return { success: true, folder, exists: true, created: response.ok };
    }

    throw new Error(`Failed to create folder: ${response.status}`);
  } catch (error) {
    console.log('Folder creation may have failed, but will continue:', error.message);
    // Continue even if folder creation fails - the folder might already exist
    // Try to ensure manifest exists anyway
    try {
      await loadJson('.manifest.json');
    } catch (err) {
      await updateManifest([]);
    }
    return { success: true, folder, exists: true, created: false };
  }
}

function generateFilename(type = 'state') {
  const now = new Date();
  const timestamp = now.toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
  return `${type}-${timestamp}-v1.json`;
}

async function saveJson(filename, data, createLatest = false) {
  if (!isConfigured()) {
    throw new Error('OCI PAR URL not configured');
  }

  const jsonString = JSON.stringify(data);

  try {
    // Save to main folder
    const url = getUrl(filename);
    const response = await fetch(url, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
      },
      body: jsonString,
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Failed to save to OCI: ${response.status} ${errorText}`);
    }

    let latestName = null;
    if (createLatest) {
      latestName = `latest/${filename}`;
      const latestUrl = getUrl(latestName);
      const latestResponse = await fetch(latestUrl, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: jsonString,
      });

      if (!latestResponse.ok) {
        console.error('Failed to save to latest folder:', latestResponse.status);
      }
    }

    return {
      success: true,
      folder: getPARFolder(),
      objectName: filename,
      latestObject: latestName
    };
  } catch (error) {
    throw new Error(`Failed to save JSON to OCI: ${error.message}`);
  }
}

async function loadJson(filename) {
  if (!isConfigured()) {
    throw new Error('OCI PAR URL not configured');
  }

  try {
    const url = getUrl(filename);
    const response = await fetch(url);

    if (response.status === 404) {
      throw new Error(`File not found: ${filename}`);
    }

    if (!response.ok) {
      throw new Error(`Failed to load from OCI: ${response.status}`);
    }

    const jsonString = await response.text();
    const parsed = JSON.parse(jsonString);
    return parsed;
  } catch (error) {
    throw new Error(`Failed to load JSON from OCI: ${error.message}`);
  }
}

// Conditional read: returns { notModified: true } when the object still has `etag`,
// { missing: true } when it does not exist, else { data, etag }.
async function getJson(filename, etag) {
  if (!isConfigured()) throw new Error('OCI PAR URL not configured');
  const response = await fetch(getUrl(filename), { headers: etag ? { 'If-None-Match': etag } : {} });
  if (response.status === 304) return { notModified: true };
  if (response.status === 404) return { missing: true };
  if (!response.ok) throw new Error(`Failed to load ${filename} from OCI: ${response.status}`);
  return { data: JSON.parse(await response.text()), etag: response.headers.get('etag') };
}

// Conditional write: with `ifMatch` the write only succeeds if nobody changed the object since.
// Throws an error with `conflict: true` when another writer got there first.
async function putJson(filename, data, ifMatch) {
  if (!isConfigured()) throw new Error('OCI PAR URL not configured');
  const response = await fetch(getUrl(filename), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...(ifMatch ? { 'If-Match': ifMatch } : {}) },
    body: JSON.stringify(data),
  });
  if (response.status === 412) throw Object.assign(new Error(`OCI write conflict on ${filename}`), { conflict: true });
  if (!response.ok) throw new Error(`Failed to save ${filename} to OCI: ${response.status} ${await response.text()}`);
  return { etag: response.headers.get('etag') };
}

async function listFiles(prefix = '') {
  if (!isConfigured()) {
    throw new Error('OCI PAR URL not configured');
  }

  // Try to load a manifest file that lists all files
  try {
    const manifest = await loadJson('.manifest.json');
    if (manifest && Array.isArray(manifest.files)) {
      return {
        success: true,
        folder: getPARFolder(),
        files: manifest.files.filter(f => !prefix || f.name.startsWith(prefix))
      };
    }
  } catch (err) {
    // Manifest doesn't exist, return empty list
  }

  // PAR URLs don't support directory listing
  // Return empty list and suggest using a manifest
  console.warn('Listing files via PAR URL is not supported. Consider maintaining a manifest file.');
  return {
    success: true,
    folder: getPARFolder(),
    files: []
  };
}

async function updateManifest(newFiles) {
  if (!isConfigured()) {
    return;
  }
  try {
    // Load existing manifest
    let existingFiles = [];
    try {
      const manifest = await loadJson('.manifest.json');
      if (manifest && Array.isArray(manifest.files)) {
        existingFiles = manifest.files;
      }
    } catch (err) {
      // Manifest doesn't exist yet, that's fine
    }

    // Merge new files with existing ones
    const fileMap = new Map();
    existingFiles.forEach(f => fileMap.set(f.name, f));
    newFiles.forEach(f => fileMap.set(f.name, f));

    const updatedManifest = {
      version: 1,
      lastUpdated: new Date().toISOString(),
      files: Array.from(fileMap.values())
    };

    await saveJson('.manifest.json', updatedManifest, false);
  } catch (err) {
    console.error('Failed to update manifest:', err.message);
  }
}

async function deleteObject(filename) {
  if (!isConfigured()) {
    throw new Error('OCI PAR URL not configured');
  }

  try {
    const url = getUrl(filename);
    const response = await fetch(url, {
      method: 'DELETE',
    });

    if (!response.ok && response.status !== 404) {
      throw new Error(`Failed to delete from OCI: ${response.status}`);
    }

    return {
      success: true,
      folder: getPARFolder(),
      objectName: filename
    };
  } catch (error) {
    throw new Error(`Failed to delete object from OCI: ${error.message}`);
  }
}

async function backupAllData(db, meta) {
  if (!isConfigured()) {
    throw new Error('OCI PAR URL not configured');
  }

  const timestamp = generateFilename('backup');
  const backupData = {
    timestamp: new Date().toISOString(),
    schemaVersion: 1,
    meta,
    data: db
  };

  await ensureFolder();
  const result = await saveJson(timestamp, backupData, true);

  // Update manifest with the new backup files (merged with existing)
  await updateManifest([
    { name: timestamp, type: 'backup', size: JSON.stringify(backupData).length, lastModified: new Date().toISOString() },
    { name: 'latest/backup.json', type: 'backup', size: JSON.stringify(backupData).length, lastModified: new Date().toISOString() }
  ]);

  return result;
}

async function restoreAllData(filename = null) {
  if (!isConfigured()) {
    throw new Error('OCI PAR URL not configured');
  }

  const targetFile = filename || `latest/backup.json`;
  const backupData = await loadJson(targetFile);

  return backupData;
}

export {
  isConfigured,
  ensureFolder,
  generateFilename,
  saveJson,
  loadJson,
  getJson,
  putJson,
  listFiles,
  deleteObject,
  backupAllData,
  restoreAllData,
  updateManifest
};
