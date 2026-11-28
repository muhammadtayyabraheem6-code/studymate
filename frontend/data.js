/*
  Sample semester for the three design previews only.
  The real app will show each student's own courses and progress.
*/
window.SAMPLE = {
  student: { name: 'Tayyab', xp: 1240 },
  lessons: 31,
  quizAccuracy: 78,
  cardsMastered: 146,
  // The lesson the student stopped in the middle of (Notes and Flashcards done, Quiz left).
  resume: { courseId: 'cn', topicIndex: 11, stepsDone: 2 },
  courses: [
    {
      id: 'wt', code: 'WT', name: 'Web Technologies',
      units: [
        ['Foundations of the web', ['How the web works', 'HTML document structure', 'Semantic HTML', 'Forms and validation']],
        ['Styling and layout', ['CSS selectors and specificity', 'Box model and positioning', 'Flexbox', 'CSS Grid', 'Responsive design']],
        ['Client-side JavaScript', ['JavaScript fundamentals', 'DOM and events', 'Fetch and async JavaScript', 'Browser storage']],
        ['Server side', ['HTTP and REST', 'Node.js and Express', 'Databases on the server', 'Authentication and sessions']],
        ['Quality and delivery', ['Web security basics', 'Performance', 'Accessibility', 'Deployment', 'Revision and project']],
      ],
      covered: [0, 1, 2, 3, 4, 5, 6, 7, 8],
    },
    {
      id: 'daa', code: 'DAA', name: 'Design & Analysis of Algorithms',
      units: [
        ['Foundations', ['Algorithms and pseudocode', 'Asymptotic notation', 'Recurrences and the master theorem']],
        ['Divide and conquer', ['Merge sort', 'Quick sort', 'Binary search', "Strassen's matrix multiplication"]],
        ['Greedy algorithms', ['Activity selection', 'Huffman coding', 'Fractional knapsack', 'Minimum spanning trees']],
        ['Dynamic programming', ['0/1 knapsack', 'Longest common subsequence', 'Matrix chain multiplication', 'Floyd-Warshall']],
        ['Graphs and complexity', ['BFS and DFS', "Dijkstra's algorithm", 'P, NP and NP-completeness', 'Approximation algorithms', 'Revision']],
      ],
      covered: [0, 1, 2, 3, 4, 5],
    },
    {
      id: 'cn', code: 'CN', name: 'Computer Networks',
      units: [
        ['Network basics', ['OSI and TCP/IP models', 'Physical media and signals', 'Switching and multiplexing']],
        ['Data link layer', ['Framing and error detection', 'MAC protocols and Ethernet', 'Switches and VLANs']],
        ['Network layer', ['IPv4 addressing and subnetting', 'Distance vector routing', 'Link state routing', 'IPv6 and NAT']],
        ['Transport layer', ['UDP', 'TCP three-way handshake', 'Flow and congestion control', 'Socket programming']],
        ['Application layer and security', ['DNS', 'HTTP and the web', 'Email protocols', 'Network security basics', 'Firewalls and VPNs', 'Wireless networks', 'Revision']],
      ],
      covered: [0, 1, 2, 3, 4, 5, 6, 11],
    },
    {
      id: 'os', code: 'OS', name: 'Operating Systems',
      units: [
        ['Introduction', ['System calls and OS structure', 'Processes', 'Threads']],
        ['CPU scheduling', ['Scheduling criteria', 'FCFS, SJF and priority', 'Round robin and multilevel queues']],
        ['Synchronization', ['Critical section problem', 'Semaphores and mutexes', 'Classic synchronization problems', 'Deadlocks']],
        ['Memory', ['Paging', 'Segmentation', 'Virtual memory and page replacement']],
        ['Storage and protection', ['File system interface', 'File system implementation', 'Disk scheduling', 'I/O systems', 'Protection and security', 'Revision']],
      ],
      covered: [0, 1, 2, 3],
    },
    {
      id: 'se', code: 'SE', name: 'Software Engineering',
      units: [
        ['Process', ['Software process models', 'Agile and Scrum']],
        ['Requirements', ['Requirements elicitation', 'Use cases and user stories', 'Requirements specification']],
        ['Design', ['Architectural design', 'UML class and sequence diagrams', 'Design patterns', 'User interface design']],
        ['Testing', ['Levels of testing', 'Black box and white box testing', 'Verification and validation']],
        ['Management', ['Project planning and estimation', 'Risk management', 'Configuration management', 'Maintenance and evolution', 'Revision']],
      ],
      covered: [0, 1],
    },
  ],
};

/* Works out everything the dashboard shows from the raw data above. */
window.semester = function (data) {
  const courses = data.courses.map((c) => {
    const topics = c.units.flatMap(([unit, titles], u) => titles.map((title) => ({ title, unit, u })));
    topics.forEach((t, i) => { t.i = i; t.done = c.covered.includes(i); });
    return { ...c, topics, done: c.covered.length, total: topics.length };
  });

  const total = courses.reduce((n, c) => n + c.total, 0);
  const done = courses.reduce((n, c) => n + c.done, 0);

  // "Next up" = first topic not studied yet, in the course with the lowest share covered.
  const weakest = courses.slice().sort((a, b) => a.done / a.total - b.done / b.total)[0];
  const next = { course: weakest, topic: weakest.topics.find((t) => !t.done) };

  const rc = courses.find((c) => c.id === data.resume.courseId);
  const resume = { course: rc, topic: rc.topics[data.resume.topicIndex], stepsDone: data.resume.stepsDone };

  const level = Math.floor(data.student.xp / 100) + 1;
  return { courses, total, done, pct: Math.round((done / total) * 100), next, resume, level };
};

window.greeting = function () {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};

window.today = function (opts) {
  return new Date().toLocaleDateString('en-GB', opts || { weekday: 'long', day: 'numeric', month: 'long' });
};
