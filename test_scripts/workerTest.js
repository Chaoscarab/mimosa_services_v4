
async function workerTest () {
    console.log('Worker test started');

    let weekdayArr = []

    for (let i = 0; i < 7; i++) {
        let day = new Date()
        day.setDate(day.getDate() + i)
        weekdayArr.push(day)
    }

    return weekdayArr
}