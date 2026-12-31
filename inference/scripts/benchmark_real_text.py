"""Real-text prompt material for benchmark-capacity.py.

Speculative decoding only pays off when the next tokens can be guessed, so the
random-word prompts of the capacity workloads cannot measure it. These prompts
are ordinary English written for this benchmark; nothing is copied from users.
"""

CHAT_QUESTIONS = (
    "Explain {topic} to a ten-year-old in a few short paragraphs.",
    "What are the three most important things to know about {topic}? Explain each one.",
    "Write a short, friendly lesson about {topic} with one everyday example.",
    "Why does {topic} matter? Give a clear answer with reasons.",
    "Describe {topic} step by step, as if you were a patient teacher.",
    "What do people often get wrong about {topic}? Correct the mistakes kindly.",
    "Tell me how {topic} works, then give two questions I could ask to learn more.",
    "Compare {topic} with something from daily life so it is easy to remember.",
)

CHAT_TOPICS = (
    "how rainbows form", "why the sky is blue", "how plants make food from sunlight",
    "the water cycle", "why the moon changes shape", "how volcanoes erupt",
    "what causes earthquakes", "how birds fly", "why leaves change colour in autumn",
    "how the heart pumps blood", "what fractions are", "how magnets work",
    "why we have seasons", "how bees make honey", "what electricity is",
    "how a bicycle stays upright", "why the sea is salty", "how the lungs work",
    "what makes thunder and lightning", "how a seed becomes a tree",
    "why ice floats on water", "how the internet sends a message", "what gravity does",
    "how bread rises", "why we need sleep", "how a compass finds north",
    "what the planets in the solar system are like", "how fish breathe under water",
    "why some things float and others sink", "how sound travels",
    "what a food chain is", "how glaciers shape valleys", "how vaccines protect the body",
    "why the tide goes in and out", "how a rocket reaches space", "what multiplication means",
    "how recycling works", "why bones heal after a break", "how clouds form",
    "what makes a desert a desert",
)

CODE_REQUESTS = (
    "Write a Python function that {task}. Include a docstring and three example calls.",
    "Write a Python function that {task}, then write unit tests for it with unittest.",
    "Write a JavaScript function that {task}. Add comments that explain each step.",
    "Write a Python class with a method that {task}. Keep it simple and readable.",
    "Write a Python function that {task}. Handle bad input with clear error messages.",
    "Write a TypeScript function that {task}, with types for every argument and the result.",
)

CODE_TASKS = (
    "checks whether a string is a palindrome", "returns the n-th Fibonacci number",
    "counts how often each word appears in a text", "merges two sorted lists into one sorted list",
    "finds the largest and smallest numbers in a list", "converts a temperature from Celsius to Fahrenheit",
    "removes duplicate items from a list while keeping their order", "checks whether a number is prime",
    "reverses the words in a sentence", "calculates the average of a list of numbers",
    "flattens a nested list into a single list", "validates that a string looks like an email address",
    "converts a number of seconds into hours, minutes and seconds", "finds the longest word in a sentence",
    "sorts a list of people by age and then by name", "counts the vowels in a string",
    "returns every pair of numbers in a list that adds up to a target", "turns a title into a URL-friendly slug",
    "parses a line of comma-separated values into a list", "computes the factorial of a number",
    "checks whether two words are anagrams", "rotates a list to the right by k places",
    "finds the most common item in a list", "splits a list into chunks of a given size",
    "converts a Roman numeral to an integer", "capitalises the first letter of every word",
    "checks whether the brackets in a string are balanced", "computes the greatest common divisor of two numbers",
    "returns the numbers from 1 to n that are divisible by 3 or 5", "counts the days between two dates",
)

SUMMARY_REQUESTS = (
    "Summarise the notes below in five bullet points.",
    "Write a one-paragraph summary of the notes below, then list three key facts from them.",
    "Read the notes below and list the main idea of each paragraph in one sentence.",
    "Shorten the notes below to about a third of their length, keeping the most useful facts.",
)

# Each request joins a seeded choice of these, so every prompt is different real text.
SUMMARY_PARAGRAPHS = (
    "Honeybees live in colonies of many thousands, and almost all of them are workers. A worker "
    "spends her first weeks inside the hive, cleaning cells, feeding larvae and building comb from "
    "wax. Only later does she fly out to gather nectar and pollen. When a forager finds a good patch "
    "of flowers she returns and performs a dance that tells the others which direction to fly and "
    "how far. The colony stores nectar as honey so that it has food through the winter.",
    "A river begins as small streams high in the hills, fed by rain, melting snow or springs. As "
    "the streams join, the river grows wider and slower. On its way it wears away rock and soil and "
    "carries them downstream. Where the land flattens, the river drops this material and builds "
    "wide plains of rich soil, which is why so many farms and towns stand beside rivers. At the end "
    "the water reaches a lake or the sea, often spreading out into a delta.",
    "The printing press with movable type changed how ideas spread. Before it, books were copied by "
    "hand, which was slow and costly, so few people owned any. With a press, a workshop could make "
    "hundreds of copies of the same page in a day. Books became cheaper, more people learned to "
    "read, and news and new ideas travelled between cities far faster than before. Scholars could "
    "also compare identical copies of a text, which made it easier to find and fix mistakes.",
    "Sleep is not simply rest. During the night the brain moves through several stages, and each "
    "seems to do a different job. In deep sleep the body repairs muscle and releases growth "
    "hormone. In the dreaming stage the brain sorts the memories of the day, keeping some and "
    "letting others fade. Children and teenagers need more sleep than adults because their bodies "
    "and brains are still growing. Regular bedtimes and a dark, quiet room make good sleep easier.",
    "A lever is one of the simplest machines. It is a stiff bar that turns on a fixed point called "
    "the fulcrum. Pushing down on the long end lifts a load on the short end with less force than "
    "lifting it directly, although the hand has to move further. Seesaws, crowbars, scissors and "
    "bottle openers are all levers. Moving the fulcrum closer to the load makes the lift easier, "
    "which is why a long spanner loosens a tight bolt that a short one cannot.",
    "Coral reefs are built by tiny animals called polyps. Each polyp makes a hard cup of limestone "
    "around itself, and over thousands of years these cups pile up into a reef. Tiny algae live "
    "inside the polyps and share the food they make from sunlight, which is why reefs grow in "
    "clear, shallow, warm water. Reefs cover a small part of the sea floor but shelter a large "
    "share of all sea life. When the water becomes too warm the corals lose their algae and turn white.",
    "Bread rises because of yeast, a living fungus too small to see. When yeast is mixed with flour "
    "and water it feeds on the sugars in the dough and gives off carbon dioxide gas. Kneading the "
    "dough builds stretchy strands of gluten that trap the gas in thousands of small bubbles, so "
    "the dough swells. In the oven the bubbles grow, the yeast dies and the dough sets around the "
    "holes. Salt slows the yeast down, and warmth speeds it up.",
    "The first railways carried coal from mines to canals and ports, pulled by horses on wooden or "
    "iron rails. Steam locomotives replaced the horses and soon carried passengers as well as "
    "goods. A journey that had taken days by coach now took hours. Towns that gained a station "
    "grew quickly, fresh food reached cities before it spoiled, and for the first time many people "
    "could afford to travel for pleasure. Railways also made countries agree on a common clock time.",
    "A food web shows who eats whom in a place. Green plants are at the bottom because they make "
    "their own food from sunlight, water and air. Plant eaters such as rabbits and caterpillars "
    "feed on them, and meat eaters such as foxes and owls feed on the plant eaters. When plants and "
    "animals die, fungi and bacteria break them down and return the nutrients to the soil. If one "
    "kind of animal disappears, the animals that ate it or were eaten by it are affected too.",
    "Maps are drawn to scale, which means every distance on the paper stands for a larger distance "
    "on the ground. On a map with a scale of one to fifty thousand, two centimetres on the page are "
    "one kilometre in the real world. Symbols stand for things such as churches, bridges and "
    "woods, and a key explains them. Lines called contours join places of equal height, so lines "
    "that sit close together show a steep slope and lines far apart show gentle ground.",
    "Glass is made mostly from sand. The sand is heated with soda ash and limestone until it melts "
    "into a thick glowing liquid at well over a thousand degrees. A glassblower gathers a blob on "
    "the end of a hollow pipe and blows air into it to make a bubble, which can be shaped into a "
    "bottle or a bowl. Flat window glass is made by floating the liquid on a bath of molten tin. "
    "Glass can be melted and reused again and again without losing quality.",
    "The heart is a muscle about the size of a fist, and it never rests. It has two sides. The "
    "right side sends blood to the lungs, where the blood picks up oxygen. The left side then pumps "
    "that blood out to the whole body through the arteries. Veins bring the used blood back. Valves "
    "inside the heart stop blood flowing the wrong way, and their closing makes the familiar double "
    "beat. Exercise makes the heart stronger, so it can pump more blood with each beat.",
    "Deserts are places that receive very little rain, not simply places that are hot. Some of the "
    "largest deserts are cold. Plants there save water in thick stems or grow roots that reach deep "
    "underground, and many flower only after rare storms. Animals often hide from the sun in "
    "burrows and come out at night. Because there are few clouds to hold the heat, a desert that is "
    "scorching at noon can be close to freezing before dawn.",
    "A library sorts its books so that anyone can find one among many thousands. Story books are "
    "usually shelved by the author's last name. Books of facts are grouped by subject and given a "
    "number, so that all the books about birds or bridges stand together. The catalogue lists every "
    "book with its number and says whether it is on the shelf or out on loan. Librarians also help "
    "readers judge which sources can be trusted.",
    "Wind is air moving from a place of high pressure to a place of low pressure. The sun heats "
    "land faster than water, so on a warm day the air over the land rises and cooler air blows in "
    "from the sea to replace it. At night the land cools faster and the breeze turns round. On a "
    "larger scale the same uneven heating, together with the spin of the Earth, drives the steady "
    "winds that sailing ships once relied on to cross the oceans.",
    "Paper money has no value in itself. It works because everyone agrees to accept it. Long ago "
    "people swapped goods directly, which was awkward when one side had nothing the other wanted. "
    "Coins of metal solved that, but they were heavy to carry in large amounts. Banks began to give "
    "written notes that promised payment in coin, and the notes themselves started to change hands. "
    "Today most money is not paper at all but numbers stored in bank computers.",
    "Bridges are built in a few basic shapes. A beam bridge is a flat deck resting on supports and "
    "suits short gaps. An arch bridge pushes its weight outward into the banks, which lets stone "
    "span a river without any support in the middle. A suspension bridge hangs its deck from thick "
    "cables slung over tall towers and can cross more than a kilometre. Engineers choose the shape "
    "from the width of the gap, the ground on each side and the loads the bridge must carry.",
    "The seasons happen because the Earth is tilted as it travels round the sun. For part of the "
    "year the northern half leans towards the sun, so sunlight strikes it more directly and the "
    "days are longer, and it is summer there. Six months later it leans away and has winter, while "
    "the southern half has summer. Near the equator the tilt makes little difference, so the "
    "weather there changes between wet and dry rather than warm and cold.",
)

SUMMARY_PARAGRAPH_COUNT = 10
