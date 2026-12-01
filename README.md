# Property Based Testing of VS Code Extensions with help of fast check.

Program & result for the research project are on open source VS Code extensions written in TypeScript:

- **Task-2:** find the runnable TypeScript repositories.
- **Task-3:** find generic defects with [fast check](https://fast-check.dev/).
- **Task-4:** find race conditions with fast-check schedulers.

## Results

| | |
|---|---|
| Repositories in the dataset | 430 |
| Repositories with at least 5% TypeScript-related files | 307 |
| Runnable repositories | 215 |
| Functions tested with fast-check (one per file) | 6152 |
| Tests passed / failed | 4319 / 1833 |
| Race candidates tested | 350 |
| Races confirmed | 63 in 49 files |

## Requirements

- Python 3.10 or newer
- Node.js 20 or newer, with npm
- Internet access to the npm registry
- About 10 GB of free disk space

## How to run

Run these in Windows Command Prompt, from this folder (on Linux or macOS use `python3`):

```
python -m pip install -r requirements.txt
cd harness
npm install
cd ..
python run_all.py --dataset yzz0229-VSCODE-DATA.zip --work C:\fchwork
```

`run_all.py` this reads the dataset from zip directly and runs Task-2, Task-3 and Task-4 in 1 repository at a time, deleting each repository's `node_modules` when it is done. It takes several hours. If it stops and ran the same command again and it continues where it left off.

Each task can also be run on its own: `task2/find_runnable.py` then `task3/run_fastcheck.py`, then `task4/run_race.py`, all with the same `--dataset` and `--work` options.

## What each task does

- **Task-2** : Repository counts as TypeScript when atleast 5% of its file are TypeScript-related. It counts it as runnable when its dependencies installed, it builds and its compiled entry point load and export `activate()`.
- **Task-3** : For one function in every TypeScript file the parameter types are turned into fast-check generators. The test checks that the function does not throw and also does not leave unhandled rejections and which returns its declared type.
- **Task-4** : async functions that read shared state `await` then write it are run concurrently under `fc.scheduler()`. A race is reported when the result differs from running the same calls one after another.

All code ran against a stub of the VS Code API inside a sandbox that blocks file deletion, child processes and network access.

## Output files

| File | Content |
|---|---|
| `RUNNABLE.md` | names of the runnable repositories |
| `task2/output/ts_classification.csv` | TypeScript share of every repository |
| `task2/output/execution_results.csv` | install, build and load result of every TypeScript repository |
| `task3/output/task3_fastcheck_results.csv` | fast-check results, using the columns from the assignment |
| `task3/output/task3_files_not_tested.csv` | files without a test, with the reason |
| `task4/output/task4_race_results.csv` | race results, using the columns from the assignment |
| `task4/output/task4_race_details.csv` | every race candidate and its outcome |

## Limitations

- Tests run against a stub of the VS Code API rather than inside VS Code so some failures may depend on how the stub behaves.
- Test files that cannot be loaded outside VS Code are not tested. They are listed in `task3_files_not_tested.csv`.
- Task-4 reports only races that fast-check actually reproduced. A function with no reported race is not proven race-free.

## Executed repositories

All 307 TypeScript repositories were executed.

<details>
<summary>Show the list</summary>

- 076923-python-image-preview: not runnable (build failed)
- 42Crunch-vscode-openapi: runnable
- aaron-bond-better-comments: runnable
- aeschli-vscode-css-formatter: not runnable (entry point did not load)
- akamud-vscode-theme-onedark: not runnable (build failed)
- akamud-vscode-theme-onelight: not runnable (build failed)
- alefragnani-vscode-bookmarks: not runnable (entry point did not load)
- alefragnani-vscode-project-manager: not runnable (entry point did not load)
- AlexCovizzi-vscode-sqlite: runnable
- alexkrechik-VSCucumberAutoComplete: runnable
- almenon-arepl-vscode: runnable
- amir9480-vscode-laravel-extra-intellisense: runnable
- angular-vscode-ng-language-service: not runnable (entry point did not load)
- ansible-vscode-ansible: runnable
- astral-sh-ruff-vscode: runnable
- atlassian-atlascode: not runnable (build failed)
- austin------code-gnu-global: runnable
- aws-aws-toolkit-vscode: not runnable (entry point did not load)
- azemoh-vscode-one-monokai: not runnable (build failed)
- azure-azure-dev: not runnable (entry point did not load)
- Azure-bicep: not runnable (entry point did not load)
- Azure-vscode-azureterraform: runnable
- bash-lsp-bash-language-server: not runnable (entry point did not load)
- BeardedBear-bearded-theme: not runnable (entry point did not load)
- Binaryify-OneDark-Pro: not runnable (entry point did not load)
- bmewburn-vscode-intelephense: runnable
- Borvik-vscode-postgres: runnable
- brapifra-vscode-phpserver: runnable
- bungcip-better-toml: runnable
- burkeholland-simple-react-snippets: runnable
- castwide-vscode-solargraph: runnable
- certinia-debug-log-analyzer: not runnable (entry point did not load)
- Chakroun-Anas-turbo-console-log: runnable
- ChristianKohler-NpmIntellisense: runnable
- ChristianKohler-PathIntellisense: runnable
- chrmarti-vscode-regex: runnable
- clangd-vscode-clangd: runnable
- clinyong-vscode-css-modules: runnable
- CodeZombieCH-vscode-gitignore: runnable
- codingyu-laravel-goto-view: runnable
- codota-tabnine-vscode: runnable
- CoenraadS-Bracket-Pair-Colorizer-2: runnable
- cs50-ddb50.vsix: runnable
- cs50-extension-uninstaller.vsix: not runnable (install failed)
- cs50-presentation-mode.vsix: runnable
- cschlosser-doxdocgen: runnable
- cweijan-vscode-database-client: not runnable (entry point did not load)
- danielpinto8zz6-c-cpp-compile-run: runnable
- Dart-Code-Dart-Code: runnable
- Dart-Code-Flutter: runnable
- deerawan-vscode-dash: runnable
- denoland-vscode_deno: runnable
- dongli0x00-python-preview: runnable
- DonJayamanne-gitHistoryVSCode: runnable
- DonJayamanne-javaVSCode: not runnable (build failed)
- DonJayamanne-jquerysnippets: not runnable (entry point did not load)
- DonJayamanne-vscode-python-manager: runnable
- DotJoshJohnson-vscode-xml: runnable
- dotnet-interactive: not runnable (entry point did not load)
- dotnet-vscode-csharp: runnable
- dotnet-vscode-dotnet-pack: runnable
- dotnet-vscode-dotnet-runtime: not runnable (entry point did not load)
- dsznajder-vscode-es7-javascript-react-snippets: not runnable (entry point did not load)
- dzhavat-bracket-pair-toggler: runnable
- ecmel-vscode-html-css: runnable
- editorconfig-editorconfig-vscode: runnable
- EmersonGarrido-bracket-pair-dlw: runnable
- espressif-vscode-esp-idf-extension: runnable
- fabric8-analytics-fabric8-analytics-vscode-extension: not runnable (install failed)
- FallenMax-mithril-emmet: runnable
- felipecaputo-git-project-manager: runnable
- firefox-devtools-vscode-firefox-debug: runnable
- firsttris-vscode-jest-runner: runnable
- forcedotcom-salesforcedx-vscode: not runnable (build failed)
- forcedotcom-salesforcedx-vscode-slds: runnable
- formulahendry-vscode-auto-close-tag: runnable
- formulahendry-vscode-auto-rename-tag: not runnable (build failed)
- formulahendry-vscode-code-runner: runnable
- formulahendry-vscode-docker-explorer: runnable
- formulahendry-vscode-mysql: runnable
- formulahendry-vscode-terminal: runnable
- foxundermoon-vs-shell-format: not runnable (entry point did not load)
- franneck94-vscode-c-cpp-runner: runnable
- fwcd-vscode-kotlin: runnable
- george-alisson-html-preview-vscode: runnable
- github-vscode-github-actions: runnable
- gitkraken-vscode-gitlens: not runnable (entry point did not load)
- gitpod-io-openvscode-server: not runnable (build failed)
- glenn2223-vscode-live-sass-compiler: runnable
- glideapps-quicktype: not runnable (build failed)
- glitchbl-laravel-create-view: runnable
- golang-vscode-go: runnable
- graphql-graphiql: not runnable (build failed)
- HarshdeepGupta-live-html-preview: runnable
- hashicorp-vscode-terraform: runnable
- hbenl-vscode-test-explorer: runnable
- hediet-vscode-drawio: not runnable (entry point did not load)
- hellopao-view-in-browser: runnable
- hoovercj-vscode-power-mode: runnable
- Huachao-vscode-restclient: runnable
- humy2833-FTP-Simple: not runnable (build failed)
- iCrawl-discord-vscode: runnable
- idahogurl-vs-code-prettier-eslint: not runnable (entry point did not load)
- IHunte-Laravel-Blade-Wrapper: runnable
- ikappas-vscode-phpcs: runnable
- infeng-vscode-react-typescript: not runnable (build failed)
- infinity1207-angular2-switcher: runnable
- ivalexa-vscode-angular2-files: runnable
- janisdd-vscode-edit-csv: runnable
- jchannon-csharpextensions: runnable
- jest-community-vscode-jest: runnable
- jmrog-vscode-nuget-package-manager: runnable
- johnpapa-vscode-angular-snippets: not runnable (build failed)
- johnpapa-vscode-peacock: runnable
- JohnstonCode-svn-scm: runnable
- juanfranblanco-vscode-solidity: runnable
- julia-vscode-julia-vscode: runnable
- junstyle-vscode-php-cs-fixer: runnable
- kamikillerto-vscode-colorize: runnable
- kasecato-vscode-docomment: runnable
- kasecato-vscode-intellij-idea-keybindings: not runnable (entry point did not load)
- kbrose-vsc-python-indent: not runnable (entry point did not load)
- kisstkondoros-codemetrics: runnable
- kisstkondoros-gutter-preview: runnable
- kleber-swf-vscode-unity-code-snippets: runnable
- KnisterPeter-vscode-github: runnable
- kokororin-vscode-phpfmt: not runnable (entry point did not load)
- kondratyev-nv-vscode-python-test-adapter: runnable
- kreativjos-csharpextensions: not runnable (entry point did not load)
- LeetCode-OpenSource-vscode-leetcode: not runnable (entry point did not load)
- leizongmin-vscode-node-module-intellisense: runnable
- lishu-vscode-svg2: not runnable (entry point did not load)
- liximomo-vscode-sftp: not runnable (build failed)
- Lonefy-vscode-JS-CSS-HTML-formatter: runnable
- lostintangent-gitdoc: runnable
- Marus-cortex-debug: not runnable (entry point did not load)
- material-extensions-vscode-material-icon-theme: not runnable (entry point did not load)
- mattbierner-vscode-color-info: not runnable (entry point did not load)
- mgmcdermott-vscode-language-babel: runnable
- mhutchie-vscode-git-graph: runnable
- Microsoft-azure-pipelines-vscode: runnable
- Microsoft-azuredatastudio: not runnable (build failed)
- microsoft-playwright-vscode: runnable
- microsoft-vscode-autopep8: runnable
- microsoft-vscode-azure-account: not runnable (entry point did not load)
- Microsoft-vscode-azureappservice: runnable
- Microsoft-vscode-azurearmtools: runnable
- Microsoft-vscode-azurecli: runnable
- microsoft-vscode-azurecontainerapps: runnable
- Microsoft-vscode-azurefunctions: runnable
- Microsoft-vscode-azureresourcegroups: runnable
- Microsoft-vscode-azurestaticwebapps: runnable
- microsoft-vscode-azurestorage: runnable
- microsoft-vscode-azurevirtualmachines: runnable
- microsoft-vscode-black-formatter: runnable
- Microsoft-vscode-chrome-debug-core: runnable
- microsoft-vscode-cmake-tools: not runnable (entry point did not load)
- microsoft-vscode-cosmosdb: runnable
- Microsoft-vscode-cpptools: not runnable (entry point did not load)
- microsoft-vscode-docker: runnable
- Microsoft-vscode-edge-devtools: runnable
- Microsoft-vscode-eslint: not runnable (entry point did not load)
- microsoft-vscode-flake8: runnable
- microsoft-vscode-gradle: not runnable (build failed)
- microsoft-vscode-hexeditor: runnable
- Microsoft-vscode-htmlhint: runnable
- microsoft-vscode-isort: runnable
- Microsoft-vscode-java-debug: runnable
- Microsoft-vscode-java-dependency: runnable
- Microsoft-vscode-java-pack: runnable
- Microsoft-vscode-java-test: not runnable (entry point did not load)
- Microsoft-vscode-jshint: not runnable (entry point did not load)
- Microsoft-vscode-jupyter: not runnable (build failed)
- Microsoft-vscode-jupyter-cell-tags: runnable
- Microsoft-vscode-jupyter-slideshow: runnable
- microsoft-vscode-livepreview: runnable
- microsoft-vscode-lombok: runnable
- Microsoft-vscode-makefile-tools: not runnable (entry point did not load)
- Microsoft-vscode-maven: runnable
- microsoft-vscode-mono-debug: not runnable (build failed)
- Microsoft-vscode-mssql: runnable
- Microsoft-vscode-notebook-renderers: runnable
- Microsoft-vscode-npm-scripts: not runnable (entry point did not load)
- Microsoft-vscode-postgresql: not runnable (build failed)
- Microsoft-vscode-pull-request-github: not runnable (build failed)
- Microsoft-vscode-pwa: not runnable (entry point did not load)
- microsoft-vscode-pylint: runnable
- Microsoft-vscode-python: runnable
- microsoft-vscode-python-debugger: runnable
- microsoft-vscode-react-native: not runnable (build failed)
- microsoft-vscode-serial-monitor: not runnable (entry point did not load)
- Microsoft-vscode-spring-boot-dashboard: runnable
- Microsoft-vscode-spring-initializr: runnable
- Microsoft-vscode-sublime-keybindings: runnable
- microsoft-vscode-test-adapter-converter: runnable
- Microsoft-vscode-tslint: runnable
- Microsoft-vscode-typescript-tslint-plugin: runnable
- mihai-vlc-path-autocomplete: runnable
- mike7515-code-beautifier: runnable
- mintlify-vscode-docs: runnable
- misogi-vscode-ruby-rubocop: runnable
- mitaki28-vscode-clang: runnable
- mjbvz-vscode-markdown-checkboxes: not runnable (entry point did not load)
- mjbvz-vscode-markdown-emoji: not runnable (entry point did not load)
- mjbvz-vscode-markdown-mermaid: runnable
- mohd-akram-vscode-html-format: runnable
- mongodb-js-vscode: not runnable (build failed)
- mrcrowl-vscode-easy-less: runnable
- mrmlnc-vscode-scss: runnable
- ms-iot-vscode-ros: runnable
- mshr-h-vscode-verilog-hdl-support: runnable
- mtxr-vscode-sqltools: not runnable (build failed)
- naoray-laravel-goto-components: not runnable (entry point did not load)
- negokaz-vscode-live-server-preview: runnable
- neild3r-vscode-php-docblocker: runnable
- NeverCL-vscode-java-run: runnable
- NilsJPWerner-autoDocstring: runnable
- Njanderson-resmon: runnable
- njqdev-vscode-python-typehint: runnable
- nrwl-nx-console: not runnable (entry point did not load)
- oderwat-vscode-indent-rainbow: runnable
- onecentlin-laravel-blade-snippets-vscode: runnable
- oracle-javavscode: not runnable (entry point did not load)
- peakchen90-vscode-open-in-default-browser: runnable
- pmneo-ts-importer: runnable
- PowerShell-vscode-powershell: runnable
- pranaygp-vscode-css-peek: not runnable (entry point did not load)
- prettier-prettier-vscode: not runnable (entry point did not load)
- prisma-language-tools: runnable
- qjebbs-vscode-plantuml: runnable
- qwtel-sqlite-viewer-vscode: not runnable (entry point did not load)
- redhat-developer-vscode-commons: not runnable (entry point did not load)
- redhat-developer-vscode-java: runnable
- redhat-developer-vscode-xml: runnable
- redhat-developer-vscode-yaml: runnable
- REditorSupport-vscode-R: runnable
- RiFi2k-format-html-in-php: runnable
- ritwickdey-vscode-live-sass-compiler: runnable
- ritwickdey-vscode-live-server: runnable
- rubyide-vscode-ruby: not runnable (build failed)
- rust-lang-vscode-rust: runnable
- ryu1kn-vscode-partial-diff: not runnable (entry point did not load)
- serayuzgur-crates: runnable
- Sertion-vscode-gitblame: runnable
- shanalikhan-code-settings-sync: not runnable (entry point did not load)
- shardulm94-vscode-trailingspaces: runnable
- shd101wyy-vscode-markdown-preview-enhanced: runnable
- Shopify-ruby-lsp: runnable
- shufo-vscode-blade-formatter: not runnable (entry point did not load)
- sibiraj-s-vscode-scss-formatter: runnable
- SimonSiefke-vscode-svg-preview: not runnable (build failed)
- skyran1278-js-jsx-snippets: runnable
- sleistner-vscode-fileutils: runnable
- soates-Auto-Import: runnable
- SonarSource-sonarlint-vscode: runnable
- sql-formatter-org-sql-formatter: not runnable (build failed)
- stef-levesque-vscode-shader: runnable
- streetsidesoftware-vscode-spell-checker: runnable
- stringham-move-ts: runnable
- styled-components-vscode-styled-components: not runnable (entry point did not load)
- stylelint-vscode-stylelint: not runnable (entry point did not load)
- SudoKillMe-vscode-extensions-open-in-browser: runnable
- sveltejs-language-tools: runnable
- tailwindlabs-tailwindcss-intellisense: runnable
- tal7aouy-theme: not runnable (entry point did not load)
- tamasfe-taplo: runnable
- TheColorRed-vscode-laravel-artisan: runnable
- TheRealSyler-vscode-sass-indented: not runnable (entry point did not load)
- tht13-html-preview-vscode: runnable
- tht13-Python-vscode: runnable
- TobiahZ-unity-tools: runnable
- Tom-Bonnike-vscode-formatting-toggle: runnable
- tonybaloney-vscode-pets: runnable
- twxs-vs.language.cmake: runnable
- Tyriar-vscode-lorem-ipsum: runnable
- Tyriar-vscode-sort-lines: runnable
- usernamehw-vscode-error-lens: runnable
- vadimcn-codelldb: not runnable (entry point did not load)
- vincaslt-vscode-highlight-matching-tag: runnable
- vscode-django-vscode-django: not runnable (entry point did not load)
- vscode-icons-vscode-icons: runnable
- vscode-kubernetes-tools-vscode-kubernetes-tools: runnable
- vscode-shellcheck-vscode-shellcheck: runnable
- VSCodeVim-Vim: not runnable (entry point did not load)
- vuejs-language-tools: runnable
- vuejs-vetur: runnable
- vysker-vscode-php-formatter: runnable
- wakatime-vscode-wakatime: runnable
- wesbos-cobalt2-vscode: not runnable (entry point did not load)
- whenSunSet-vscode-chatgpt: runnable
- whizkydee-vscode-palenight-theme: not runnable (build failed)
- wijmo-gc-excelviewer: runnable
- withastro-language-tools: not runnable (entry point did not load)
- wix-import-cost: runnable
- wmaurer-vscode-change-case: runnable
- Wscats-browser-preview: runnable
- Wscats-compile-hero: runnable
- xaverh-vscode-clang-format-provider: runnable
- xdebug-vscode-php-debug: runnable
- yandeu-five-server-vscode: runnable
- yoavbls-pretty-ts-errors: runnable
- yzhang-gh-vscode-markdown: not runnable (build failed)
- zabel-xyz-local-history: runnable
- ZainChen-vscode-json: runnable
- Zignd-HTML-CSS-Class-Completion: not runnable (entry point did not load)
- zobo-vscode-php-intellisense: runnable
- zxh0-vscode-proto3: runnable

</details>
