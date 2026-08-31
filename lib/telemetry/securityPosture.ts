export function getSecurityPosture() {
  return {
    generatedAt: new Date().toISOString(),
    controls: [
      { control: 'remote_url_ssrf', status: 'implemented', evidence: 'Validated DNS target pinning for native and Playwright website requests; redirects and subresources are revalidated.' },
      { control: 'prompt_injection_screening', status: 'implemented', evidence: 'Scraped content is sanitized and instruction-like content can route leads to verification_required.' },
      { control: 'subprocess_argument_safety', status: 'implemented', evidence: 'Instagram subprocess inputs are passed as explicit arguments rather than shell commands.' },
      { control: 'new_source_review_required', status: 'process', evidence: 'Every new provider must document input validation, untrusted-content handling, provenance, and secret boundaries before enablement.' },
      { control: 'live_send_gate', status: process.env.PRODUCTION_SENDING_ENABLED === 'true' ? 'enabled_with_consent_checks' : 'simulation_only', evidence: 'Approval, consent, suppression, destination, idempotency, and cooldown checks run before the send endpoint can mark a dispatch.' },
    ],
  };
}

