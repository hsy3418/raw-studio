# Lens correction dependencies and distribution gate

Lens correction uses the locally installed `lensfunpy==1.18.0` wrapper with its bundled Lensfun native engine and calibration database. The Linux wheel exercised during development reports native Lensfun `0.3.4.0`. Raw Studio does not download profiles at runtime, load a mutable system database, copy user photographs into a profile service, or modify upstream database files.

These are **separate licenses**; the wrapper's MIT license does not relicense the native engine or profile database:

- **lensfunpy wrapper** — Copyright (c) 2014 Maik Riechert, MIT. [Project/source](https://github.com/letmaik/lensfunpy). Full notice below, transcribed from `lensfunpy-1.18.0.dist-info/licenses/LICENSE` in the installed wheel.
- **Lensfun library** — Lensfun project and contributors, GNU LGPL version 3. [Upstream license statement](https://lensfun.github.io/manual/latest/license.html), [LGPL text](https://lensfun.github.io/manual/latest/lgpl.html), [source](https://github.com/lensfun/lensfun). Preserve the source distribution's individual copyright and license notices.
- **Lensfun calibration database** — Lensfun project and database contributors, Creative Commons Attribution–ShareAlike 3.0. [Database/source](https://github.com/lensfun/lensfun/tree/master/data), [legal code](https://creativecommons.org/licenses/by-sa/3.0/legalcode), [upstream license statement](https://lensfun.github.io/manual/latest/license.html). Calibration is supplied as part of the pinned wrapper package, unmodified by this application. Credit belongs to the upstream profile contributors, not Raw Studio. Preserve any per-file contributor notices if redistributing the database.

The repository currently installs dependencies with `uv sync --locked`; it does not contain a standalone redistributed native binary or copied profile database. This document is attribution and an engineering release gate, not legal advice or a declaration that a future packaged app is license-complete.

**Before distributing a Mac bundle, installer, wheel aggregate or modified profile database:** inventory the actual artifacts shipped (including transitive native libraries), include the applicable full license/copyright texts, preserve attribution, determine and satisfy LGPL corresponding-source/replacement or relinking obligations for that build, and meet CC BY-SA requirements for database redistribution/adaptations. Pin and identify the actual source corresponding to each bundled binary/database, not merely a moving branch link. A link to upstream alone is not a substitute for these obligations. Application-code licensing remains a separate decision.

## lensfunpy MIT notice

The MIT License (MIT)

Copyright (c) 2014 Maik Riechert

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
