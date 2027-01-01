function booleanSetting(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true') return true;
    if (normalized === 'false') return false;
  }
  return fallback;
}

export function isRegistrationAllowed(settings = {}) {
  const allowRegistrations = booleanSetting(settings.allowRegistrations, true);
  const maintenanceMode = booleanSetting(settings.maintenanceMode, false);
  return allowRegistrations && !maintenanceMode;
}
