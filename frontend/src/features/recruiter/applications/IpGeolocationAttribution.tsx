/** DB-IP's City Lite data is CC BY 4.0: every page that shows its results
 * links back to DB-IP.com (docs/security.md § 6b). */
export function IpGeolocationAttribution() {
  return (
    <p className="muted ip-geo-attribution">
      <a href="https://db-ip.com" target="_blank" rel="noopener noreferrer">
        IP Geolocation by DB-IP
      </a>
    </p>
  );
}
