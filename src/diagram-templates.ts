/**
 * @module diagram-templates
 * @description The sample diagrams of the Insert PlantUML, Insert Mermaid and Insert D2 submenus.
 *
 * Key behaviors:
 * - The kinds of diagrams, their order and their text are those of Plotdown
 * - The text of a sample that is also a snippet is read from the snippet, so the two are always the same
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

/** The diagram languages, in the order of the submenus. */
export const TEMPLATE_LANGUAGES = ['plantuml', 'mermaid', 'd2'] as const;

export type TemplateLanguage = typeof TEMPLATE_LANGUAGES[number];

/** Text of a sample: the prefix of the Markdown snippet that has it, or its snippet text without the fence. */
type TemplateText = { snippet: string } | { body: string };

/** The samples by language and kind, in the order of the submenus. */
export const DIAGRAM_TEMPLATES: Readonly<Record<TemplateLanguage, Readonly<Record<string, TemplateText>>>> = {
    plantuml: {
        sequence: { snippet: 'plantuml-sequence' },
        usecase: { snippet: 'plantuml-usecase' },
        class: { snippet: 'plantuml-class' },
        object: { snippet: 'plantuml-object' },
        activity: { snippet: 'plantuml-activity' },
        component: { snippet: 'plantuml-component' },
        deployment: { snippet: 'plantuml-deployment' },
        state: { snippet: 'plantuml-state' },
        timing: {
            body: `@startuml
robust "\${1:Web Browser}" as browser
concise "\${2:Web Server}" as server

@0
browser is Idle
server is Idle

@100
browser is Waiting
server is Processing

@300
server is Waiting

@500
browser is Processing
server is Idle

@700
browser is Idle
@enduml`,
        },
        json: {
            body: `@startjson
{
  "name": "\${1:Alice}",
  "age": 30,
  "active": true,
  "roles": ["admin", "editor"],
  "address": {
    "city": "\${2:Tokyo}",
    "zip": "100-0001"
  }
}
@endjson`,
        },
        yaml: {
            body: `@startyaml
name: \${1:Alice}
age: 30
active: true
roles:
  - admin
  - editor
address:
  city: \${2:Tokyo}
  zip: 100-0001
@endyaml`,
        },
        network: {
            body: `@startnwdiag
nwdiag {
  network \${1:dmz} {
    address = "210.x.x.x/24"
    web01 [address = "210.x.x.1"];
    web02 [address = "210.x.x.2"];
  }
  network \${2:internal} {
    address = "172.x.x.x/24";
    web01 [address = "172.x.x.1"];
    web02 [address = "172.x.x.2"];
    db01;
    db02;
  }
}
@endnwdiag`,
        },
        wireframe: {
            body: `@startsalt
{+
  \${1:Login}
  ==
  \${2:User name} | "alice         "
  \${3:Password}  | "****          "
  [ ] Remember me
  [Cancel] | [  OK  ]
}
@endsalt`,
        },
        archimate: {
            body: `@startuml
!include <archimate/Archimate>

Business_Actor(customer, "\${1:Customer}")
Business_Service(ordering, "\${2:Ordering Service}")
Application_Component(shop, "\${3:Web Shop}")
Application_Service(orderApi, "\${4:Order API}")
Technology_Node(server, "\${5:App Server}")

Rel_Serving(ordering, customer, "serves")
Rel_Realization(orderApi, ordering)
Rel_Realization(shop, orderApi)
Rel_Realization(server, shop)
@enduml`,
        },
        gantt: { snippet: 'plantuml-gantt' },
        mindmap: { snippet: 'plantuml-mindmap' },
        wbs: {
            body: `@startwbs
* \${1:Website Project}
** \${2:Planning}
*** Requirements
*** Schedule
** \${3:Design}
*** Wireframes
*** Visual Design
** \${4:Development}
*** Frontend
*** Backend
** \${5:Launch}
*** Testing
*** Release
@endwbs`,
        },
        er: { snippet: 'plantuml-er' },
    },
    mermaid: {
        sequence: { snippet: 'mermaid-sequence' },
        usecase: { snippet: 'mermaid-usecase' },
        class: { snippet: 'mermaid-class' },
        flowchart: { snippet: 'mermaid-flow' },
        state: { snippet: 'mermaid-state' },
        json: { snippet: 'mermaid-json' },
        yaml: { snippet: 'mermaid-yaml' },
        gantt: { snippet: 'mermaid-gantt' },
        mindmap: { snippet: 'mermaid-mindmap' },
        er: { snippet: 'mermaid-er' },
        journey: {
            body: `journey
    title \${1:Online Shopping}
    section \${2:Browse}
        Search products: 4: Customer
        Read reviews: 3: Customer
    section \${3:Purchase}
        Add to cart: 5: Customer
        Checkout: 2: Customer, System
    section \${4:Delivery}
        Track package: 3: Customer
        Receive package: 5: Customer`,
        },
        pie: { snippet: 'mermaid-pie' },
        quadrant: {
            body: `quadrantChart
    title \${1:Feature Prioritization}
    x-axis \${2:Low Effort} --> \${3:High Effort}
    y-axis \${4:Low Impact} --> \${5:High Impact}
    quadrant-1 Plan carefully
    quadrant-2 Do first
    quadrant-3 Fill in
    quadrant-4 Skip
    Search: [0.3, 0.8]
    Dark mode: [0.2, 0.4]
    Export: [0.7, 0.7]
    Plugins: [0.85, 0.3]`,
        },
        requirement: {
            body: `requirementDiagram

    requirement \${1:login_req} {
        id: 1
        text: Users must log in with a password.
        risk: high
        verifymethod: test
    }

    functionalRequirement \${2:reset_req} {
        id: 1.1
        text: Users can reset their password by email.
        risk: medium
        verifymethod: inspection
    }

    element \${3:auth_module} {
        type: module
    }

    \${3:auth_module} - satisfies -> \${1:login_req}
    \${2:reset_req} - derives -> \${1:login_req}`,
        },
        gitgraph: { snippet: 'mermaid-git' },
        c4: {
            body: `C4Context
    title \${1:System Context}
    Person(customer, "\${2:Customer}", "Buys products online")
    System(shop, "\${3:Web Shop}", "Sells products")
    System_Ext(payment, "\${4:Payment Provider}", "Processes card payments")
    System_Ext(mail, "\${5:Mail Service}", "Sends emails")

    Rel(customer, shop, "Uses")
    Rel(shop, payment, "Charges cards via")
    Rel(shop, mail, "Sends emails via")`,
        },
        timeline: { snippet: 'mermaid-timeline' },
        sankey: {
            body: `sankey-beta
\${1:Salary},\${3:Budget},4000
\${2:Bonus},\${3:Budget},1000
\${3:Budget},Housing,1500
\${3:Budget},Food,800
\${3:Budget},Transport,400
\${3:Budget},Savings,1800
\${3:Budget},Other,500`,
        },
        xychart: {
            body: `xychart-beta
    title "\${1:Monthly Sales}"
    x-axis [Jan, Feb, Mar, Apr, May, Jun]
    y-axis "\${2:Sales (units)}" 0 --> 500
    bar [120, 180, 240, 300, 360, 420]
    line [100, 160, 220, 280, 340, 400]`,
        },
        block: {
            body: `block-beta
    columns 3
    frontend["\${1:Frontend}"] space api["\${2:API}"]
    space:3
    cache[("\${3:Cache}")] space db[("\${4:Database}")]

    frontend --> api
    api --> db
    api --> cache`,
        },
        packet: {
            body: `packet-beta
    title \${1:UDP Header}
    0-15: "Source Port"
    16-31: "Destination Port"
    32-47: "Length"
    48-63: "Checksum"
    64-95: "Data (variable length)"`,
        },
        kanban: {
            body: `kanban
    todo[\${1:To Do}]
        task1[Write specification]
        task2[Design UI]
    doing[\${2:In Progress}]
        task3[Implement login]
    done[\${3:Done}]
        task4[Set up repository]
        task5[Choose framework]`,
        },
        architecture: {
            body: `architecture-beta
    group cloud(cloud)[\${1:Cloud}]

    service internet(internet)[\${2:Internet}]
    service web(server)[\${3:Web Server}] in cloud
    service db(database)[\${4:Database}] in cloud
    service storage(disk)[\${5:Storage}] in cloud

    internet:R --> L:web
    web:R --> L:db
    web:B --> T:storage`,
        },
        radar: {
            body: `radar-beta
    title \${1:Skill Assessment}
    axis design["Design"], frontend["Frontend"], backend["Backend"]
    axis testing["Testing"], devops["DevOps"]
    curve alice["\${2:Alice}"]{4, 5, 3, 4, 2}
    curve bob["\${3:Bob}"]{2, 3, 5, 3, 5}
    max 5
    min 0`,
        },
        treemap: {
            body: `treemap-beta
"\${1:Products}"
    "\${2:Hardware}"
        "Laptops": 40
        "Monitors": 25
    "\${3:Software}"
        "Licenses": 20
        "Subscriptions": 30
    "\${4:Services}"
        "Support": 15`,
        },
        agentflow: { snippet: 'mermaid-agentflow' },
        cynefin: { snippet: 'mermaid-cynefin' },
        eventmodeling: { snippet: 'mermaid-eventmodel' },
        ishikawa: { snippet: 'mermaid-fishbone' },
        railroad: { snippet: 'mermaid-railroad' },
        treeview: { snippet: 'mermaid-tree' },
        venn: { snippet: 'mermaid-venn' },
        wardley: { snippet: 'mermaid-wardley' },
    },
    d2: {
        sequence: { snippet: 'd2-sequence' },
        class: { snippet: 'd2-class' },
        flow: { snippet: 'd2-flow' },
        component: { snippet: 'd2-comp' },
        er: { snippet: 'd2-er' },
        basic: { snippet: 'd2-basic' },
        grid: { snippet: 'd2-grid' },
        icon: { snippet: 'd2-icon' },
        markdown: { snippet: 'd2-markdown' },
        tooltip: { snippet: 'd2-tooltip' },
        style: { snippet: 'd2-style' },
    },
};

/**
 * Read the text of a sample as a VS Code snippet, with its fence.
 *
 * @param extensionPath - Folder of the extension, which has the snippet files.
 * @param language - Language of the diagram.
 * @param kind - Key of the sample in {@link DIAGRAM_TEMPLATES}.
 * @returns The text for a `vscode.SnippetString`.
 */
export function readDiagramTemplate(extensionPath: string, language: TemplateLanguage, kind: string): string {
    const template = DIAGRAM_TEMPLATES[language][kind];
    if ('body' in template) return `\`\`\`${language}\n${template.body}\n\`\`\``;
    const file = path.join(extensionPath, 'snippets', `${language}-markdown.code-snippets`);
    const snippets = Object.values(JSON.parse(readFileSync(file, 'utf8')) as Record<string, { prefix: string; body: string[] }>);
    return snippets.find(({ prefix }) => prefix === template.snippet)!.body.join('\n');
}
