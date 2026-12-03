# Contributing / 参与开发

Keep the browser application offline and the rules engine usable without a DOM. When changing an archive check, add a minimal synthetic regression and an expected outcome. Use generated sample names and data. Keep runtime scripts free of package imports, remote fonts, analytics, external images and network calls.

请用合成数据复现问题，在提交中说明预期结果与实际结果。不要上传真实作业、私有材料、令牌或本地绝对路径。新增检查时应同时维护中英文提示、键盘路径及损坏输入的测试。

Start with the commands in the [README](README.md). Run the ZIP, rule and receipt tests, rebuild the standalone distribution, then run browser acceptance. Include the OS, browser version, input mode, schema version and a minimal synthetic sample when reporting a compatibility issue. Any change to file formats or privacy claims belongs in the changelog and documentation.

Original code, generated demos and their tests are licensed under [MIT](LICENSE).
