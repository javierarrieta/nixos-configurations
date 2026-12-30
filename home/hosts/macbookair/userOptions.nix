{
  username = "javier";
  userHome = "/Users/javier";
  codeDir = "/Users/javier/code";
  gitName = "Javier Arrieta";
  gitEmail = "javier@techdelivery.es";
  gitDefaultBranch = "main";
  githubUser = "javierarrieta";
  pythonVersion = "3.12";
  homeManagerConfigDir = "/Users/javier/code/nixos-configurations";

  # Adds `llm01-halogen-public`, a second route to the same halogen model through titan's public
  # front door, for when this laptop is off both the LAN and the WireGuard mesh. The LAN provider
  # stays the default -- see the `llm01-halogen` block in modules/home-manager/dev-tools.nix for why
  # the value is a keychain lookup and why the key is not in this file.
  #
  # Requires the keychain entry on THIS machine; it is not created by Nix and does not travel between
  # MacBooks:
  #   security add-generic-password -a javier -s llm-titan -U -w
  pi.publicApiKey = "!security find-generic-password -a javier -s llm-titan -w";

  # The classifier endpoint (2026-12-14). Same keychain idiom as publicApiKey and the same rule:
  # the entry is created on THIS machine and does not travel between MacBooks.
  #   security add-generic-password -a javier -s jev-classifier -U -w
  # The value is titan's JEV_API_KEY (k8s-titan `apply/10-secrets/jev-secrets.yaml`), which jev
  # enforces on every route but /health. A wrong value here does not disable the detector -- it
  # registers and then takes the fail-open "unavailable" path on every hit.
  pi.classifier.apiKey = "!security find-generic-password -a javier -s jev-classifier -w";

  # Fermion Research's Neutrino-2, started on demand with `neutrino-server`
  # (modules/home-manager/local-neutrino.nix) on 127.0.0.1:8001. Port 8001
  # avoids omlx on 8000 and the autocomplete server on 8081.
  pi.extraProviders.local-neutrino = {
    baseUrl = "http://127.0.0.1:8001/v1";
    api = "openai-completions";
    # fermion ignores the key; pi requires the field to be present.
    apiKey = "dummy";
    compat = {
      supportsDeveloperRole = true;
      supportsReasoningEffort = true;
      supportsUsageInStreaming = true;
    };
    models = [
      {
        id = "neutrino-2";
        name = "neutrino-2 (local fermion)";
        reasoning = true;
        input = [ "text" ];
        contextWindow = 131072;
        maxTokens = 16384;
      }
    ];
  };
}
