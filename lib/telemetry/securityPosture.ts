export function getSecurityPosture() {
  return {
    generatedAt: new Date().toISOString(),
    controls: [
      { control: 'remote_url_ssrf', status: 'implemented', evidence: 'Validated DNS target pinning for native and Playwright website requests; redirects and subresources are revalidated.' },
      { control: 'prompt_injection_screening', status: 'implemented', evidence: 'Text from websites is cleaned before the AI sees it, and only facts from fixed rules reach a score or an email.' },
      { control: 'new_source_review_required', status: 'process', evidence: 'Every new provider must document input validation, untrusted-content handling, provenance, and secret boundaries before enablement.' },
      { control: 'live_send_gate', status: 'implemented', evidence: 'No email goes out by itself: the user approves the text and presses "Send email" for each one. Right before that the app checks permission where the law asks for it, the do-not-contact list, the address, the 30-day pause, the daily limit and what became of the last emails.' },
    ],
  };
}

