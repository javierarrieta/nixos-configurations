{
  username = "javier";
  userHome = "/Users/javier";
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
        # Two models this omlx server serves are deliberately NOT declared:
        #   * Qwen3.8-27B-oQ4e-mtp -- too slow to drive an agent with, removed
        #     2026-11-29. Dropping the entry only keeps it out of pi's /model list;
        #     omlx still loads it on request. Its old entry was also wrong about
        #     context: contextWindow 262144 against a server max_model_len of
        #     130000 (which is omlx's own per-model max_context_window too), so pi
        #     would have filled past the endpoint's limit before compacting. Fix
        #     that number before ever re-adding it.
        #   * flint-int4 -- served here as well, but reached through `rec` rather
        #     than through pi, so declaring it would only duplicate a route.
        #
        # Numbers for what IS declared come from the server itself
        # (`curl localhost:8000/v1/models`) rather than from a hand-edit. maxTokens
        # is the OUTPUT cap and stays well under the context, because the prompt has
        # to fit in what is left.
        {
          id = "Ornith-1.5-35B-A3B-MLX-6bit";
          name = "Ornith-1.5-35B-A3B-MLX-6bit (local omlx)";
          input = [ "text" ];
          contextWindow = 65000;
          maxTokens = 32768;
        }
        # `reasoning` is left off for Ornith because it is unverified here. If it
        # answers with reasoning_content, add `reasoning = true;` -- pi only offers
        # the thinking levels a model declares.
        #
        # Inkling is the other model worth declaring, downloaded 2026-11-29 20:59
        # (~/.omlx/hf_download_tasks.json). Its numbers come from the server too:
        # `curl 127.0.0.1:8000/v1/models` answers model_type "vlm",
        # max_model_len 1048576.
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
          id = "Inkling-2-Mini-oQ4e-mtp";
          name = "Inkling-2-Mini-oQ4e-mtp (local omlx)";
          reasoning = true;
          input = [
            "text"
            "image"
          ];
          contextWindow = 1048576;
          maxTokens = 65536;
        }
      ];
    };
  };
}
