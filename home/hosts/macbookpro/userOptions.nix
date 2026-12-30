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

  pi = {
    # Adds `llm01-halogen-public`, a second route to the same halogen model through titan's public
    # front door, for when this laptop is off both the LAN and the WireGuard mesh. The LAN provider
    # stays the default -- see the `llm01-halogen` block in modules/home-manager/dev-tools.nix for why
    # the value is a keychain lookup and why the key is not in this file.
    #
    # Requires the keychain entry on THIS machine; it is not created by Nix and does not travel
    # between MacBooks:  security add-generic-password -a javier -s llm-titan -U -w
    publicApiKey = "!security find-generic-password -a javier -s llm-titan -w";

    # The classifier endpoint -- and, more than that, this laptop's switch for the whole
    # secret-routing detector. `secret-routing.ts` is loaded on every host but registers
    # nothing until models.json carries `providers.typesafe`, and that key appears only when
    # a host sets `pi.classifier.apiKey` (modules/home-manager/pi/default.nix:366). Declared
    # here rather than in models.json for the reason `publicApiKey` above already gives:
    # models.json is a read-only symlink into the store.
    #
    # Requires the keychain entry on THIS machine, exactly like `llm-titan` -- Nix does not
    # create it and it does not travel between MacBooks:
    #   security add-generic-password -a javier -s jev-classifier -U -w
    #
    # What this turns on: every read/bash/grep result is adjudicated before it can reach a
    # remote model, and one the classifier calls secret-bearing is withheld -- placeholder
    # text in place of the content, with the decision logged. Measured 2026-12-12 (design
    # doc §6.3), the classifier scores text *about* credentials at 0.93-0.95, above
    # CONFIDENCE = 0.8: a README saying "replace <YOUR_API_KEY> here" and a certificate PEM
    # both read as secrets, and no threshold in 0.5-0.9 changes that. Expect false withholds
    # on benign content until the criteria text is retuned. The remedies are the two the
    # withheld placeholder itself names: `/model` to a local provider and re-read, or
    # `/secret-guard-clear` once a false positive is confirmed. There is deliberately no
    # `/route-pin` here -- that command does not exist in phase 1 (design doc §5a), and
    # naming it as the escape was an error rather than a hint.
    #
    # Chosen over coder-workspace-titan deliberately: that is the daily driver, and a false
    # withhold there costs an agent a confused turn mid-task. The cost here is that the §2b
    # sample only grows when this laptop actually runs pi, so the gate takes longer to
    # become measurable than it would on the busy host.
    classifier.apiKey = "!security find-generic-password -a javier -s jev-classifier -w";

    # This laptop runs omlx locally (127.0.0.1:8000, OpenAI-compatible).
    #
    # Declared here rather than in ~/.pi/agent/models.json because that file is a
    # read-only symlink into the store since 605839a -- pi reads it, nothing
    # writes it, and an edit there is impossible instead of merely temporary.
    # The provider lived only in the hand-edited file until then, so the switch
    # that added the link dropped it (kept at models.json.pre-link) and the local
    # model disappeared from /model.
    extraProviders.local-omlx = {
      baseUrl = "http://127.0.0.1:8000/v1";
      api = "openai-completions";
      # omlx ignores the key; pi requires the field to be present.
      apiKey = "dummy";
      compat = {
        supportsDeveloperRole = true;
        supportsReasoningEffort = true;
        supportsUsageInStreaming = true;
      };
      models = [
        # One entry, `default`, and it is not a model: it is an omlx ALIAS. The
        # model behind it changes more often than this file should, so the name pi
        # asks for is fixed and omlx decides what answers.
        #
        # Rotating models is therefore an omlx operation, not a Nix one: set the
        # alias in the omlx admin panel (it lands in ~/.omlx/model_settings.json
        # and applies without a server restart), moving it off whatever held it.
        # /v1/models advertises the alias and requests accept either the alias or
        # the directory name, and pi puts the literal string `default` on every
        # request, so omlx resolves it per request -- no pi restart, no reload, no
        # switch. What is behind it right now:
        #   curl -s 127.0.0.1:8000/v1/models | jq -r '.data[].id'
        #
        # What is declared below is a CLAIM about whatever currently holds the
        # alias, because pi cannot ask an endpoint for its limits. These are
        # Inkling's numbers, measured from the server (`curl 127.0.0.1:8000/v1/models`
        # answers model_type "vlm", max_model_len 1048576). Rotating to a model of
        # the same shape is free. Rotating to a smaller or text-only model is not:
        # pi would fill past that server's max_model_len before compacting, and
        # attach images the model cannot read, and the only fix is editing these
        # four numbers. That is the whole cost of the alias, and it is why they are
        # measured rather than guessed. The same reasoning covers
        # compaction.reserveTokens (39321, global, modules/home-manager/pi/default.nix):
        # harmless against 1M, and it would not be against 65k (39321 is ~60.5%
        # of a 65,000-token window).
        #
        # maxTokens is the OUTPUT cap and stays well under the context, because the
        # prompt has to fit in what is left.
        #
        # `input` carries "image" because the endpoint accepts image content parts,
        # measured rather than inferred from model_type: a base64 PNG sent as an
        # image_url part came back correctly described ("small red rectangle at
        # top-left"), with prompt_tokens 17 -> 31. config.json has a real
        # vision_config, so this is a VLM and not a text model advertising one.
        # Without "image" pi never attaches images and the vision tower idles.
        #
        # `reasoning = true` describes the output, not a control. The model emits
        # reasoning_content on every request (measured: 14 reasoning tokens for
        # "Say OK"), but omlx does not honour reasoning_effort for it. Two probes:
        #   * reasoning_effort="banana" was accepted silently. The model's own chat
        #     template reads that variable and raises on an unknown value, so the
        #     field never reaches the template -- omlx drops it upstream.
        #   * "none" vs "high" on one prompt: 114 vs 142 reasoning tokens. Noise.
        # So pi's /thinking levels are cosmetic on this model and `off` still
        # thinks. Deliberately no thinkingLevelMap: the `off -> none` mapping that
        # makes halogen's "off" really mean off (0 reasoning tokens, see
        # modules/home-manager/pi/default.nix) does not hold here, and a map would
        # promise a control that does not exist.
        #
        # contextWindow is the server's advertised 1048576. On this 64 GiB box a
        # million-token prompt is not something the KV cache will enjoy; if a long
        # session thrashes, cap it with omlx's own per-model `max_context_window`
        # (`~/.omlx/model_settings.json`) instead of lowering this number, so pi and
        # the server keep agreeing on one value.
        {
          id = "default";
          name = "default (local omlx)";
          reasoning = true;
          input = [
            "text"
            "image"
          ];
          contextWindow = 1048576;
          maxTokens = 65536;
        }
        # Models this server still answers by directory name, deliberately NOT
        # declared -- they would be a second way to name the same weights, and the
        # point of the alias is that pi names one thing:
        #   * Inkling-2-Mini-oQ4e-mtp -- the model behind `default` as of
        #     2026-12-05, and the source of every number above. Downloaded
        #     2026-11-29 20:59 (~/.omlx/hf_download_tasks.json).
        #   * Ornith-1.5-35B-A3B-MLX-6bit -- 65000 ctx, text-only, reasoning
        #     unverified. Aliasing `default` onto this one means lowering
        #     contextWindow to 65000, dropping "image", and cutting maxTokens;
        #     until then pi would overrun it.
        #   * Qwen3.8-27B-oQ4e-mtp -- too slow to drive an agent with, dropped
        #     2026-11-29. Its old entry claimed contextWindow 262144 against a
        #     server max_model_len of 130000 (omlx's own per-model
        #     max_context_window), which is the concrete failure the paragraph
        #     above is written to prevent.
        #   * flint-int4 -- reached through `rec` rather than through pi, so
        #     declaring it would only duplicate a route.
      ];
    };
  };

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
